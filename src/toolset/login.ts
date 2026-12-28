import type { RecruitPage } from '../browser/recruit-page.js';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sleep } from '../common/utils.js';
import {
  LIEPIN_LPT_API,
  lptFetch,
  AuthExpiredError,
  RiskControlError,
  PageUnavailableError,
  RISK_PAGE_HINT,
  assertPageNotBlanked,
  isRiskPageUrl,
  safeGoto,
} from '../common/lpt-utils.js';
import { CdpBrowser, closeRemoteBrowser, probeRemoteHeadless } from '../browser/cdp_browser.js';
import { getConfig } from '../config.js';

export interface LoginOptions {
  timeout?: number;
  force?: boolean;
}

type SessionState = 'ok' | 'anonymous' | 'risk';

const SESSION_PROBE_URL = `${LIEPIN_LPT_API}/api/com.liepin.recruitbff.lpt.jobmanage.list`;

const LOGIN_RATE_LIMIT = 3;
const RATE_WINDOW_MS = 24 * 60 * 60 * 1000;

function historyFile(dir: string = getConfig().configDir): string {
  return join(dir, 'login-history.json');
}

export function readRecentLogins(now: number = Date.now(), dir?: string): number[] {
  const file = historyFile(dir);
  try {
    const raw = JSON.parse(readFileSync(file, 'utf-8'));
    if (!Array.isArray(raw?.interactive)) throw new SyntaxError('invalid login history');
    const list: unknown[] = raw.interactive;
    return list
      .map((t) => Number(t))
      .filter((t) => Number.isFinite(t) && now - t < RATE_WINDOW_MS)
      .sort((a, b) => a - b);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    if (!(error instanceof SyntaxError)) throw new Error('无法读取登录历史，请检查文件权限。');
    console.error('登录历史损坏，按空历史处理，无法核实过去 24 小时登录次数。');
    return [];
  }
}

export function recordLogin(now: number = Date.now(), dir?: string): void {
  try {
    const target = dir ?? getConfig().configDir;
    mkdirSync(target, { recursive: true });
    const list = [...readRecentLogins(now, dir), now];
    writeFileSync(historyFile(dir), JSON.stringify({ interactive: list }));
  } catch {
    throw new Error('无法保存登录历史，已停止交互登录，请检查配置目录权限。');
  }
}

function hoursUntilQuotaFrees(logins: number[], now: number): number {
  const oldest = logins[0];
  if (oldest === undefined) return 0;
  return Math.max(1, Math.ceil((oldest + RATE_WINDOW_MS - now) / (60 * 60 * 1000)));
}

// 安全拦截页的标题也含“招聘”，需用鉴权接口判断会话。
async function probeSession(page: RecruitPage): Promise<SessionState> {
  page.assertAvailable();
  if (isRiskPageUrl(page.url())) return 'risk';

  const requestVo = {
    keywordKind: '0',
    keyword: '',
    curPage: 0,
    pageSize: 1,
    jobListType: '0',
    shareFlag: '2',
  };
  const form = new URLSearchParams();
  form.set('requestVo', JSON.stringify(requestVo));

  try {
    const data = await lptFetch(page, SESSION_PROBE_URL, { body: form.toString() });
    return data?.flag === 1 ? 'ok' : 'anonymous';
  } catch (e) {
    if (e instanceof PageUnavailableError) throw e;
    assertPageNotBlanked(page, '探测登录态');
    if (e instanceof RiskControlError) {
      return 'risk';
    }
    if (e instanceof AuthExpiredError) return 'anonymous';
    throw e;
  }
}

function onLoginPage(page: RecruitPage): boolean {
  return /\/login|\/signin|\/passport/.test(page.url());
}

export async function login(page: RecruitPage, options: LoginOptions): Promise<any> {
  const { timeout = 120 } = options;
  const force = options.force === true || String(options.force) === 'true';

  console.log('正在打开猎聘招聘者端...');
  await safeGoto(page, 'https://lpt.liepin.com/');
  await sleep(2000);
  page.assertAvailable();

  const initial = onLoginPage(page) ? 'anonymous' : await probeSession(page);
  if (initial === 'ok' && !force) {
    console.log('');
    console.log('✅ 登录态仍然有效，无需重新登录（浏览器未重启）');
    console.log('   要强制重新走一遍扫码流程：liepin login --force');
    console.log('');
    return {
      success: true,
      message: '登录态仍然有效（复用现有会话，未重启浏览器）',
      reused: true,
    };
  }

  const now = Date.now();
  const recent = readRecentLogins(now);
  if (recent.length >= LOGIN_RATE_LIMIT && !force) {
    console.log('');
    console.log(`⛔ 已拦下这次登录：过去 24 小时内已经登录 ${recent.length} 次（上限 ${LOGIN_RATE_LIMIT} 次）`);
    console.log('   反复「关实例 → 重启 → 重新扫码」正是猎聘判定「行为异常」的输入，');
    console.log(`   继续重试只会加重风控。建议 ${hoursUntilQuotaFrees(recent, now)} 小时后再试。`);
    console.log('   确认必须现在登录：liepin login --force');
    console.log('');
    return {
      success: false,
      message: `24 小时内登录次数已达上限（${recent.length}/${LOGIN_RATE_LIMIT}），已拦截以免触发风控。确需登录请加 --force`,
      rate_limited: true,
    };
  }
  if (recent.length > 0) {
    console.log(`ℹ️  过去 24 小时内这是第 ${recent.length + 1} 次登录（上限 ${LOGIN_RATE_LIMIT} 次）。`);
  }

  let activePage = page;
  let restarted: CdpBrowser | null = null;
  try {
    const headless = await probeRemoteHeadless();
    activePage.assertAvailable();
    if (headless === true) {
      console.log('当前浏览器是无头的，正在切换成有头窗口以便扫码...');
      await closeRemoteBrowser();
      process.env.LIEPIN_HEADLESS = 'false';
      restarted = new CdpBrowser({ headless: false, allowRiskPage: true });
      activePage = await restarted.launch();
      await safeGoto(activePage, 'https://lpt.liepin.com/');
      await sleep(2000);
    }

    activePage.assertAvailable();
    recordLogin(now);
    return await waitForLogin(activePage, timeout);
  } finally {
    await restarted?.disconnect();
  }
}

async function waitForLogin(page: RecruitPage, timeout: number): Promise<any> {
  console.log('');
  console.log('═══════════════════════════════════════════════════════════');
  console.log('  请在浏览器中完成登录（扫码或账号密码）');
  console.log('  这是招聘者端 (lpt.liepin.com)');
  console.log('  登录成功后会自动检测');
  console.log('═══════════════════════════════════════════════════════════');
  console.log('');

  const startTime = Date.now();
  const timeoutMs = timeout * 1000;
  const PROBE_INTERVAL_MS = 5000;
  let lastProbe = 0;
  let riskNoticeShown = false;
  let lastState: SessionState = 'anonymous';

  while (Date.now() - startTime < timeoutMs) {
    page.assertAvailable();
    const elapsed = Math.floor((Date.now() - startTime) / 1000);
    process.stdout.write(`\r  等待登录中... ${elapsed}s / ${timeout}s`);

    // 人工登录允许停在验证页，空白页仍须立即停止。
    assertPageNotBlanked(page, '等待登录');

    if (isRiskPageUrl(page.url()) && !riskNoticeShown) {
      riskNoticeShown = true;
      lastState = 'risk';
      showRiskNotice();
    }

    if (!onLoginPage(page) && Date.now() - lastProbe >= PROBE_INTERVAL_MS) {
      lastProbe = Date.now();
      lastState = await probeSession(page);

      if (lastState === 'risk' && !riskNoticeShown) {
        riskNoticeShown = true;
        showRiskNotice();
      }

      if (lastState === 'ok') {
        console.log('');
        console.log('✅ 登录成功！');
        console.log('   已登录猎聘招聘者端（已通过鉴权接口验证）');
        console.log('   Cookie 已保存到用户数据目录');
        console.log('');

        return {
          success: true,
          message: '登录成功',
          reused: false,
        };
      }
    }

    await sleep(1000);
  }

  page.assertAvailable();
  console.log('');
  if (lastState === 'risk' || riskNoticeShown) {
    console.log('❌ 登录未完成：卡在猎聘安全验证上');
    console.log('   在浏览器里点「点击验证」过掉滑块，再用更长的窗口重试：');
    console.log('   liepin login --timeout 600');
  } else {
    console.log('❌ 登录超时，请重试');
  }

  return {
    success: false,
    message: lastState === 'risk' || riskNoticeShown ? '卡在猎聘安全验证，登录未完成' : '登录超时',
  };
}

function showRiskNotice(): void {
  console.log('');
  console.log('⚠️  猎聘弹出了安全验证（行为异常）');
  console.log('   请在浏览器窗口里点「点击验证」并完成滑块，这里会继续等待。');
  console.log(`   ${RISK_PAGE_HINT}`);
  console.log('');
}

export const loginCommand = {
  name: 'login',
  description: '登录猎聘招聘者端（登录态仍有效时直接复用，不重启浏览器）',
  args: [
    { name: 'timeout', type: 'int', default: 120, help: '登录超时时间（秒）' },
    { name: 'force', type: 'bool', default: false, help: '强制重新扫码登录（跳过复用与 24 小时频率保护）' },
  ],
  columns: [
    { header: '结果', key: 'result', width: 80 },
  ],
  func: login,
};
