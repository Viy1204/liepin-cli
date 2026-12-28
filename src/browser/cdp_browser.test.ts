import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import puppeteer, { type Browser, type CDPSession } from 'puppeteer-core';
import {
  CdpBrowser,
  stopTimedOutBrowser,
  probeRemoteHeadless,
  REMOTE_DEBUGGING_PORT,
  resolveHeadlessFromEnv,
  selectRecruitTarget,
  toWindowsCommandLine,
} from './cdp_browser.js';

const HEADLESS_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/151.0.0.0 Safari/537.36';
const HEADFUL_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/151.0.0.0 Safari/537.36';

function withEnv(vars: Record<string, string>, fn: () => void): void {
  const names = ['LIEPIN_HEADLESS', 'RECRUIT_BROWSER_HIDDEN'];
  const saved: Record<string, string | undefined> = {};
  for (const n of names) {
    saved[n] = process.env[n];
    delete process.env[n];
  }
  try {
    for (const [k, v] of Object.entries(vars)) process.env[k] = v;
    fn();
  } finally {
    for (const n of names) {
      if (saved[n] === undefined) delete process.env[n];
      else process.env[n] = saved[n];
    }
  }
}

test('默认有头：无头的 UA 自报 HeadlessChrome，等于每个请求都告诉猎聘自己是工具', () => {
  withEnv({}, () => assert.equal(resolveHeadlessFromEnv(), false));
});

test('共读变量是统一覆盖开关，不设时用本 CLI 自己的默认（有头）', () => {
  for (const v of ['true', 'TRUE', '1', 'yes', 'y']) {
    withEnv({ RECRUIT_BROWSER_HIDDEN: v }, () => assert.equal(resolveHeadlessFromEnv(), true));
  }
  for (const v of ['false', 'FALSE', '0', 'no', 'n']) {
    withEnv({ RECRUIT_BROWSER_HIDDEN: v }, () => assert.equal(resolveHeadlessFromEnv(), false));
  }
  withEnv({ RECRUIT_BROWSER_HIDDEN: 'maybe' }, () => assert.equal(resolveHeadlessFromEnv(), false));
  withEnv({ RECRUIT_BROWSER_HIDDEN: '' }, () => assert.equal(resolveHeadlessFromEnv(), false));
});

test('LIEPIN_HEADLESS 优先级高于共读变量，两个方向都生效', () => {
  withEnv({ LIEPIN_HEADLESS: 'false', RECRUIT_BROWSER_HIDDEN: 'true' }, () =>
    assert.equal(resolveHeadlessFromEnv(), false),
  );
  withEnv({ LIEPIN_HEADLESS: 'true', RECRUIT_BROWSER_HIDDEN: 'false' }, () =>
    assert.equal(resolveHeadlessFromEnv(), true),
  );
});

test('无法识别的值不当作覆盖，回落到共读变量', () => {
  withEnv({ LIEPIN_HEADLESS: 'maybe', RECRUIT_BROWSER_HIDDEN: 'false' }, () =>
    assert.equal(resolveHeadlessFromEnv(), false),
  );
});

test('固定调试端口默认 53471，紧跟 boss-cli 的 53470', () => {
  assert.equal(REMOTE_DEBUGGING_PORT, 53471);
});

test('Windows 命令行拼接：含空格的参数必须整体加引号', () => {
  const line = toWindowsCommandLine('C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', [
    '--headless=new',
    '--screen-info={0,0 1920x1080 workAreaBottom=40}',
  ]);

  assert.equal(
    line,
    '"C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe" ' +
      '--headless=new "--screen-info={0,0 1920x1080 workAreaBottom=40}"',
  );
});

test('Windows 命令行拼接：不含空白的参数保持原样，不平白加引号', () => {
  assert.equal(toWindowsCommandLine('chrome.exe', ['--remote-debugging-port=53471']),
    'chrome.exe --remote-debugging-port=53471');
});

test('Windows 命令行拼接：参数里的引号与反斜杠按 CreateProcess 规则转义', () => {
  assert.equal(toWindowsCommandLine('a.exe', ['say "hi"']), 'a.exe "say \\"hi\\""');
  assert.equal(toWindowsCommandLine('a.exe', ['C:\\dir with space\\']), 'a.exe "C:\\dir with space\\\\"');
});

test('选择招聘页时跳过无关标签，不会复用第一个页面', () => {
  const unrelated = { type: () => 'page', url: () => 'https://example.com/' };
  const recruiter = { type: () => 'page', url: () => 'https://lpt.liepin.com/recommend' };
  assert.equal(selectRecruitTarget([unrelated, recruiter]), recruiter);
});

test('多个招聘页不猜测目标；已有空白页由页面会话保留停止语义', () => {
  const target = (url: string) => ({ type: () => 'page', url: () => url });
  assert.throws(() => selectRecruitTarget([
    target('https://lpt.liepin.com/search'), target('https://lpt.liepin.com/recommend'),
  ]), /多个招聘页面/);
  const blank = target('about:blank');
  assert.equal(selectRecruitTarget([blank]), blank);
  assert.throws(() => selectRecruitTarget([target('https://example.com/')]), /没有可用的招聘页面/);
  assert.equal(selectRecruitTarget([{ type: () => 'service_worker', url: () => 'https://lpt.liepin.com/' }]), undefined);
});

test('只有本次新启动的浏览器可从默认新标签页创建工作页', () => {
  const newTab = { type: () => 'page', url: () => 'chrome://newtab/' };
  assert.equal(selectRecruitTarget([newTab], true), undefined);
  assert.throws(() => selectRecruitTarget([newTab]), /没有可用的招聘页面/);
});

test('issue27 安全 target 与人工登录例外', async t => {
  const methods: string[] = [];
  const url = 'https://safe.liepin.com/v/intercept/blankpage';
  class Session extends EventEmitter {
    detached = false;
    connection() { return undefined; }
    async send(method: string): Promise<any> {
      methods.push(method);
      if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main', loaderId: 'initial', url } } };
      if (method === 'Runtime.evaluate') return { result: { type: 'number', value: 1 } };
      return {};
    }
    async detach() { this.detached = true; }
  }
  const target = {
    type: () => 'page',
    url: () => url,
    createCDPSession: async () => {
      methods.push('createCDPSession');
      return new Session() as unknown as CDPSession;
    },
  };
  const connection = new EventEmitter();
  const browser = Object.assign(connection, {
    targets: () => [target],
    disconnect: () => { connection.emit('disconnected'); },
  });
  t.mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify({ webSocketDebuggerUrl: 'ws://fixture.invalid' })));
  t.mock.method(puppeteer, 'connect', async () => browser as unknown as Browser);

  await assert.rejects(new CdpBrowser().launch(), { name: 'RiskControlError' });
  assert.equal(methods.length, 0, '默认不能建立页面协议会话或写入视口');

  const manual = new CdpBrowser({ allowRiskPage: true });
  try {
    const page = await manual.launch();
    page.assertAvailable();
    assert.equal(page.url(), url);
    assert.equal(await page.evaluate(() => 1), 1);
    assert.ok(methods.includes('createCDPSession'));
    assert.ok(methods.includes('Emulation.setDeviceMetricsOverride'));
  } finally { await manual.disconnect(); }
});

test('probeRemoteHeadless 按 /json/version 的 UA 判模式', async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
  });

  const serve = (body: unknown, ok = true) => {
    globalThis.fetch = (async () => ({ ok, json: async () => body })) as unknown as typeof fetch;
  };

  serve({ 'User-Agent': HEADLESS_UA });
  assert.equal(await probeRemoteHeadless(1), true);

  serve({ 'User-Agent': HEADFUL_UA });
  assert.equal(await probeRemoteHeadless(1), false);

  serve({});
  assert.equal(await probeRemoteHeadless(1), null);

  serve({}, false);
  assert.equal(await probeRemoteHeadless(1), null);

  globalThis.fetch = (async () => {
    throw new Error('ECONNREFUSED');
  }) as unknown as typeof fetch;
  assert.equal(await probeRemoteHeadless(1), null);
});

test('a failed CDP disconnect is reported without masking the original risk', async t => {
  const warning = t.mock.method(console, 'error', () => {});
  t.mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify({ webSocketDebuggerUrl: 'ws://fixture.invalid' })));
  const browser = Object.assign(new EventEmitter(), {
    targets: () => [{ type: () => 'page', url: () => 'https://safe.liepin.com/captchaPage_PC' }],
    disconnect: () => { throw new Error('private endpoint'); },
  });
  t.mock.method(puppeteer, 'connect', async () => browser as unknown as Browser);
  const client = new CdpBrowser();
  await assert.rejects(client.launch(), { name: 'RiskControlError' });
  assert.equal(client.getBrowser(), null);
  const messages = JSON.stringify(warning.mock.calls.map(call => call.arguments));
  assert.match(messages, /CDP 断开失败/);
  assert.doesNotMatch(messages, /private endpoint/);
});

test('timeout cleanup tolerates only a process that has already exited', t => {
  let code = 'ESRCH';
  const kill = t.mock.method(process, 'kill', () => { throw Object.assign(new Error('fixture'), { code }); });
  stopTimedOutBrowser(1234);
  code = 'EPERM';
  assert.throws(() => stopTimedOutBrowser(1234), /启动超时，清理启动进程失败/);
  assert.equal(kill.mock.callCount(), 2);
});
