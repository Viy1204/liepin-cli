import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import puppeteer, { type Browser } from 'puppeteer-core';
import { getConfig } from '../config.js';
import { isRiskPageUrl, RiskControlError, RISK_PAGE_HINT, safeGoto } from '../common/lpt-utils.js';
import { RecruitPageSession, type RecruitPage } from './recruit-page.js';

export interface BrowserOptions {
  headless?: boolean;
  proxy?: string;
  userDataDir?: string;
  chromePath?: string;
  allowRiskPage?: boolean;
}

export const REMOTE_DEBUGGING_PORT: number = (() => {
  const raw = process.env.LIEPIN_BROWSER_REMOTE_DEBUGGING_PORT?.trim();
  if (raw) {
    const n = Number.parseInt(raw, 10);
    if (Number.isFinite(n) && n > 0 && n <= 65535) return n;
  }
  return 53471;
})();

const PROBE_TIMEOUT_MS = 800;
const LAUNCH_READY_MS = 30_000;

export function resolveHeadlessFromEnv(): boolean {
  const own = process.env.LIEPIN_HEADLESS?.trim().toLowerCase();
  if (own === 'true' || own === '1' || own === 'yes' || own === 'y') return true;
  if (own === 'false' || own === '0' || own === 'no' || own === 'n') return false;
  const shared = process.env.RECRUIT_BROWSER_HIDDEN?.trim().toLowerCase();
  if (shared === 'true' || shared === '1' || shared === 'yes' || shared === 'y') return true;
  if (shared === 'false' || shared === '0' || shared === 'no' || shared === 'n') return false;
  return false;
}

// window-size 不改变无头虚拟屏，Chrome 要求分别指定工作区边距。
const LAUNCH_ARGS_HEADLESS_SCREEN = ['--screen-info={0,0 1920x1080 workAreaBottom=40}'];

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const execFileAsync = promisify(execFile);

// Windows 命令行中，引号前和结尾的反斜杠都需要加倍。
export function toWindowsCommandLine(exe: string, args: string[]): string {
  const quote = (s: string): string => {
    if (s.length > 0 && !/[\s"]/.test(s)) return s;
    let out = '"';
    let pendingBackslashes = 0;
    for (const ch of s) {
      if (ch === '\\') {
        pendingBackslashes++;
        continue;
      }
      if (ch === '"') {
        out += '\\'.repeat(pendingBackslashes * 2 + 1) + '"';
        pendingBackslashes = 0;
        continue;
      }
      out += '\\'.repeat(pendingBackslashes) + ch;
      pendingBackslashes = 0;
    }
    return out + '\\'.repeat(pendingBackslashes * 2) + '"';
  };
  return [exe, ...args].map(quote).join(' ');
}

// detached 仍受宿主 Job Object 约束，Windows 默认经 WMI 启动以维持跨命令会话。
function shouldBreakawayFromJob(): boolean {
  if (process.platform !== 'win32') return false;
  const v = process.env.LIEPIN_SPAWN_BREAKAWAY?.trim().toLowerCase();
  return !(v === 'false' || v === '0' || v === 'no' || v === 'n');
}

async function spawnViaWmi(commandLine: string): Promise<number | null> {
  try {
    const { stdout } = await execFileAsync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        '$r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create ' +
          '-Arguments @{CommandLine=$env:LIEPIN_SPAWN_CMDLINE}; ' +
          'if ($r.ReturnValue -ne 0) { exit 1 }; $r.ProcessId',
      ],
      { env: { ...process.env, LIEPIN_SPAWN_CMDLINE: commandLine }, timeout: 15_000, windowsHide: true },
    );
    const pid = Number.parseInt(stdout.trim(), 10);
    return Number.isFinite(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

async function probeRemoteDebuggingWsEndpoint(
  port: number = REMOTE_DEBUGGING_PORT,
  timeoutMs = PROBE_TIMEOUT_MS,
): Promise<string | undefined> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: ctrl.signal });
    if (!res.ok) return undefined;
    const data = (await res.json()) as { webSocketDebuggerUrl?: string };
    const ws = data.webSocketDebuggerUrl;
    return typeof ws === 'string' && ws.length > 0 ? ws : undefined;
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

// 每条命令都是新进程，运行模式只能从常驻实例的 UA 判断。
export async function probeRemoteHeadless(
  port: number = REMOTE_DEBUGGING_PORT,
  timeoutMs = PROBE_TIMEOUT_MS,
): Promise<boolean | null> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: ctrl.signal });
    if (!res.ok) return null;
    const data = (await res.json()) as { 'User-Agent'?: string };
    const ua = data['User-Agent'];
    return typeof ua === 'string' ? /HeadlessChrome/i.test(ua) : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function closeRemoteBrowser(port: number = REMOTE_DEBUGGING_PORT): Promise<boolean> {
  const wsUrl = await probeRemoteDebuggingWsEndpoint(port);
  if (!wsUrl) return false;
  try {
    const browser = await puppeteer.connect({ browserWSEndpoint: wsUrl });
    await browser.close();
    return true;
  } catch {
    return false;
  }
}

export function selectRecruitTarget<T extends { type(): string; url(): string }>(targets: T[], freshBrowser = false): T | undefined {
  const pages = targets.filter(target => target.type() === 'page');
  const recruiterPages = pages.filter(target => {
    try {
      return ['lpt.liepin.com', 'safe.liepin.com'].includes(new URL(target.url()).hostname);
    } catch {
      return false;
    }
  });
  if (recruiterPages.length === 1) return recruiterPages[0];
  if (recruiterPages.length > 1) {
    throw new Error('猎聘浏览器打开了多个招聘页面，请保留需要操作的一个标签页后再运行命令');
  }
  if (pages.length === 1 && pages[0].url() === 'about:blank') return pages[0];
  if (freshBrowser && pages.every(target => ['chrome://newtab/', 'chrome://new-tab-page/'].includes(target.url()))) return undefined;
  if (pages.length > 0) throw new Error('猎聘浏览器中没有可用的招聘页面，请先在现有窗口打开猎聘');
  return undefined;
}

export function stopTimedOutBrowser(pid: number): void {
  try {
    process.kill(pid);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ESRCH') {
      throw new Error('浏览器启动超时，清理启动进程失败，请人工检查。', { cause: error });
    }
  }
}

export class CdpBrowser {
  private browser: Browser | null = null;
  private page: RecruitPageSession | null = null;
  private connectionAbort: AbortController | null = null;
  private options: BrowserOptions;
  private readonly config = getConfig();

  constructor(options: BrowserOptions = {}) {
    this.options = {
      headless: options.headless ?? resolveHeadlessFromEnv(),
      proxy: options.proxy ?? this.config.proxy,
      userDataDir: options.userDataDir ?? this.config.userDataDir,
      chromePath: options.chromePath ?? this.config.chromePath,
      allowRiskPage: options.allowRiskPage === true,
    };
  }

  async launch(): Promise<RecruitPage> {
    if (this.page) {
      if (!this.page.isClosed()) return this.page;
      throw new Error('页面连接已断开，请检查现有浏览器；不会自动重新连接');
    }

    const existingWsUrl = await probeRemoteDebuggingWsEndpoint();
    this.browser = existingWsUrl
      ? await puppeteer.connect({ browserWSEndpoint: existingWsUrl, defaultViewport: null })
      : await this.spawnAndConnect();

    this.connectionAbort = new AbortController();
    const connectionAbort = this.connectionAbort;
    this.browser.once('disconnected', () => connectionAbort.abort());
    try {
      let target = selectRecruitTarget(this.browser.targets(), !existingWsUrl);
      if (target && !this.options.allowRiskPage && isRiskPageUrl(target.url())) {
        throw new RiskControlError(`当前招聘页面是猎聘安全验证页（当前 ${target.url()}）。${RISK_PAGE_HINT}`);
      }
      let created = false;
      if (!target) {
        const session = await this.browser.target().createCDPSession();
        let createdTargetId: string;
        try {
          ({ targetId: createdTargetId } = await session.send('Target.createTarget', { url: 'about:blank' }));
        } finally {
          await session.detach();
        }
        target = await this.browser.waitForTarget(async candidate => {
          if (candidate.type() !== 'page') return false;
          const candidateSession = await candidate.createCDPSession();
          try {
            const { targetInfo } = await candidateSession.send('Target.getTargetInfo');
            return targetInfo.targetId === createdTargetId;
          } finally {
            await candidateSession.detach();
          }
        });
        created = true;
      }
      const activeTarget = target;
      this.browser.on('targetdestroyed', destroyed => {
        if (destroyed === activeTarget) connectionAbort.abort();
      });
      this.page = await RecruitPageSession.create(await target.createCDPSession(), {
        allowInitialBlank: created || !existingWsUrl,
        allowRiskPage: this.options.allowRiskPage,
        signal: connectionAbort.signal,
      });
      await this.page.setViewport({ width: this.config.viewport.width, height: this.config.viewport.height });
      return this.page;
    } catch (error) {
      await this.disconnect();
      throw error;
    }
  }

  private async spawnAndConnect(): Promise<Browser> {
    const executablePath = this.options.chromePath;
    if (!executablePath) {
      throw new Error('Chrome/Edge 可执行文件路径未设置。请设置 CHROME_PATH 或 PUPPETEER_EXECUTABLE_PATH 环境变量。');
    }

    const userArgs = [
      `--window-size=${this.config.viewport.width},${this.config.viewport.height}`,
      '--hide-crash-restore-bubble',
      ...(this.options.headless ? LAUNCH_ARGS_HEADLESS_SCREEN : []),
      ...(this.options.proxy ? [`--proxy-server=${this.options.proxy}`] : []),
    ];

    const chromeArgs = puppeteer
      .defaultArgs({
        browser: 'chrome',
        userDataDir: this.options.userDataDir,
        headless: this.options.headless,
        args: userArgs,
      })
      .filter((a) => a !== '--enable-automation' && a !== 'about:blank' && a !== 'data:,');

    if (!chromeArgs.some((a) => a.startsWith('--remote-debugging-'))) {
      chromeArgs.push(`--remote-debugging-port=${REMOTE_DEBUGGING_PORT}`);
    }

    let pid = shouldBreakawayFromJob()
      ? await spawnViaWmi(toWindowsCommandLine(executablePath, chromeArgs))
      : null;

    if (pid === null) {
      const proc = spawn(executablePath, chromeArgs, {
        detached: true,
        stdio: 'ignore',
        env: process.env,
      });
      proc.unref();
      pid = proc.pid ?? null;
    }

    const deadline = Date.now() + LAUNCH_READY_MS;
    while (Date.now() < deadline) {
      const wsUrl = await probeRemoteDebuggingWsEndpoint();
      if (wsUrl) return await puppeteer.connect({ browserWSEndpoint: wsUrl, defaultViewport: null });
      await sleep(300);
    }

    if (pid !== null) stopTimedOutBrowser(pid);
    throw new Error(
      `浏览器启动超时：端口 ${REMOTE_DEBUGGING_PORT} 在 ${LAUNCH_READY_MS}ms 内未就绪。` +
        `检查是否有别的实例占用了 ${this.options.userDataDir}。`,
    );
  }

  async getPage(): Promise<RecruitPage> {
    if (!this.page) {
      return this.launch();
    }
    return this.page;
  }

  async navigate(url: string): Promise<void> {
    const page = await this.getPage();
    await safeGoto(page, url);
  }

  // 跨命令复用浏览器，关闭它可能丢失会话 Cookie。
  async disconnect(): Promise<void> {
    this.connectionAbort?.abort();
    this.connectionAbort = null;
    if (this.browser) {
      try {
        await this.browser.disconnect();
      } catch {
        console.error('CDP 断开失败，请人工确认浏览器连接状态。');
      }
      this.browser = null;
      this.page = null;
    }
  }

  isConnected(): boolean {
    return this.browser?.connected ?? false;
  }

  getBrowser(): Browser | null {
    return this.browser;
  }
}
