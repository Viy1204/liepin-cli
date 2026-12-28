import assert from 'node:assert/strict';
import childProcess, { ChildProcess } from 'node:child_process';
import dns from 'node:dns';
import dgram from 'node:dgram';
import { appendFileSync, lstatSync, readFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { Socket, Server } from 'node:net';
import { homedir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { runInNewContext } from 'node:vm';

const { VERIFY_ROOT: root, VERIFY_CASE: scenario } = process.env;
function deny() {
  appendFileSync(join(root, 'denied'), 'blocked\n');
  throw new Error('Offline verification forbids network and browser processes');
}
function inside(path) {
  if (!path || !path.startsWith(root + sep) || resolve(path) !== path) return false;
  let current = root;
  for (const part of path.slice(root.length + 1).split(sep)) {
    current = join(current, part);
    if (lstatSync(current, { throwIfNoEntry: false })?.isSymbolicLink()) return false;
  }
  return true;
}
function checkEnv(env) {
  if (env.VERIFY_ROOT !== root || env.NODE_OPTIONS !== '--import=' + import.meta.url ||
      env.CHROME_PATH !== join(root, 'no-browser') || env.HOME !== env.USERPROFILE) deny();
  for (const key of ['HOME', 'USERPROFILE', 'TEMP', 'TMP', 'TMPDIR', 'APPDATA', 'LOCALAPPDATA',
    'LIEPIN_CONFIG_DIR', 'LIEPIN_USER_DATA_DIR', 'LIEPIN_SCREENSHOT_DIR', 'LIEPIN_SKILL_TARGET_DIR']) {
    if (!inside(env[key])) deny();
  }
}
checkEnv(process.env);
assert.equal(homedir(), process.env.HOME);
globalThis.fetch = Socket.prototype.connect = Server.prototype.listen = deny;
for (const api of [dns, dns.promises, dns.Resolver.prototype, dns.promises.Resolver.prototype]) {
  for (const key of Object.getOwnPropertyNames(api)) {
    if (/^(lookup|resolve|reverse)/.test(key)) api[key] = deny;
  }
}
for (const key of ['bind', 'connect', 'send', 'sendto', 'addMembership', 'addSourceSpecificMembership']) {
  dgram.Socket.prototype[key] = deny;
}
dgram.createSocket = dgram.Socket = deny;
childProcess.spawnSync = childProcess.execFileSync = childProcess.execSync = deny;
syncBuiltinESMExports();
const spawn = ChildProcess.prototype.spawn;
ChildProcess.prototype.spawn = function (options) {
  if (!['node', process.execPath].includes(options.file)) deny();
  const cwd = options.cwd ?? process.cwd();
  if (cwd !== root && !inside(cwd)) deny();
  const env = Object.create(null);
  for (const pair of options.envPairs ?? []) {
    const i = pair.indexOf('=');
    const key = pair.slice(0, i).toUpperCase();
    if (key in env) deny();
    env[key] = pair.slice(i + 1);
  }
  checkEnv(env);
  options.file = process.execPath;
  return spawn.call(this, options);
};

if (scenario) {
  const { CdpBrowser } = await import('../../../dist/browser/cdp_browser.js');
  const trace = event => appendFileSync('trace', event + '\n');
  if (scenario === 'message') {
    const { greetCommand } = await import('../../../dist/toolset/greet.js');
    const greet = greetCommand.func;
    greetCommand.func = (page, options) => {
      assert.equal(options.message, '--fixture');
      trace('message parsed');
      return greet(page, options);
    };
  }
  const token = 'fixture=only==';
  const api = 'https://api-lpt.liepin.com/api/com.liepin.';
  const routes = new Map([
    [api + 'recruitbff.lpt.recommend.init', 'init'],
    [api + 'recruitbff.lpt.recommend.get-recommend-resumes', 'get-recommend-resumes'],
    [api + 'rresume.usere.pc.resume-view', 'resume-view'],
  ]);
  function fixtureFetch(endpoint, { method, credentials, headers, body }) {
    const route = routes.get(endpoint);
    if (!route) {
      trace('rejected URL');
      throw new Error('unexpected LPT endpoint');
    }
    trace((['POST', 'PUT', 'GET'].includes(method) ? method : 'invalid') + ' ' + route);
    assert.equal(method, 'POST', 'expected POST');
    assert.equal(credentials, 'include');
    assert.equal(headers['Content-Type'], 'application/x-www-form-urlencoded');
    assert.equal(headers['x-xsrf-token'], token, 'XSRF fixture changed');
    assert.equal(headers['x-fscp-fe-version'], '1.2.3');
    assert.equal(JSON.parse(headers['x-fscp-std-info']).client_id, '40156');
    assert.equal(JSON.parse(headers['x-fscp-bi-stat']).location, 'https://lpt.liepin.com/recommend');
    assert.match(headers['x-fscp-trace-id'], /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i);
    const form = new URLSearchParams(body);
    const reply = payload => ({ ok: true, status: 200, text: async () => JSON.stringify(payload) });
    if (route === 'resume-view' && scenario === 'limit') {
      assert.deepEqual(JSON.parse(form.get('pageParamVo')), {
        resIdEncode: 'fake+id', sfrom: 'R_HOMEPAGE_RECMD', applyId: '',
      });
      return reply({ flag: 0, msg: '每日简历浏览上限' });
    }
    if (route === 'init') {
      assert.equal(body, 'ejobId=42', 'expected ejobId=42');
      if (scenario === 'auth') return reply({ flag: -1401, msg: '未登录' });
      return reply({ flag: 1, data: { ejobId: 42 } });
    }
    if (route !== 'get-recommend-resumes') deny();
    const query = JSON.parse(form.get('lpRecommendQueryInputVo'));
    assert.equal(query.ejobId, 42);
    assert.equal(query.pageSize, 1);
    return reply({ flag: 1, data: JSON.parse(readFileSync('list.json')) });
  }
  CdpBrowser.prototype.disconnect = () => trace('disconnect');
  CdpBrowser.prototype.launch = async () => {
    trace('launch');
    const busy = JSON.parse(readFileSync(join(homedir(), '.recruit-browser/liepin.busy.json')));
    assert.equal(busy.pid, process.pid);
    let url;
    return {
      goto(target) {
        trace('goto');
        assert.equal(target, 'https://lpt.liepin.com/recommend');
        url = scenario === 'captcha' ? 'https://safe.liepin.com/page/liepin/captchaPage_PC' : target;
      },
      url: () => url,
      click: deny,
      type: deny,
      evaluate(fn, ...args) {
        return runInNewContext(`(${fn.toString()})(...${JSON.stringify(args)})`, {
          window: { location: { href: url } },
          document: {
            cookie: 'other=1; XSRF-TOKEN=' + token + '; last=2',
            querySelectorAll: selector => selector === 'script[src]' ? [{ src: '/fe-lpt-pc/v1.2.3/app.js' }] : [],
          },
          fetch: fixtureFetch,
        }, { timeout: 1000, contextCodeGeneration: { strings: false, wasm: false } });
      },
    };
  };
}
