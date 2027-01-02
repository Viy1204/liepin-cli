import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  appendFileSync, copyFileSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync,
  readdirSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, parse, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

const [mode, modules = 'node_modules'] = process.argv.slice(2);
assert.ok(['doctor', 'run'].includes(mode), 'Expected doctor or run [local node_modules]');
assert.ok(Number(process.versions.node.split('.')[0]) >= 20 && !process.env.NODE_OPTIONS);
const read = path => readFileSync(path, 'utf8');
const json = path => JSON.parse(read(path));
function localDir(raw) {
  const path = resolve(raw);
  for (const value of [raw, path]) {
    assert.doesNotMatch(value, /^(?:[\\/]{2})|(?:^|[\\/])OneDrive/i, 'UNC or OneDrive forbidden');
  }
  const volume = parse(path).root;
  let current = volume;
  for (const part of path.slice(volume.length).split(sep)) {
    current = join(current, part);
    const stat = lstatSync(current);
    assert.ok(stat.isDirectory() && !stat.isSymbolicLink(), 'unsafe directory ancestor');
  }
  assert.equal(realpathSync(path), path, 'unexpected real path');
  return path;
}
const repo = localDir(process.cwd());
const deps = localDir(modules);
const scratch = localDir(tmpdir());
for (const base of [repo, deps]) {
  assert.ok(!(scratch + sep).toLowerCase().startsWith((base + sep).toLowerCase()), 'temporary directory inside project');
}

function checked(base, file) {
  let path = resolve(base);
  for (const part of file.split(/[\\/]/)) {
    assert.ok(part && part !== '..' && part !== '.', 'unsafe path');
    path = join(path, part);
    const stat = lstatSync(path);
    assert.ok(!stat.isSymbolicLink() && (stat.isDirectory() || (stat.isFile() && stat.nlink === 1)),
      'unsafe link or special file: ' + file);
  }
  assert.equal(realpathSync(path), path, 'path escapes workspace');
  return path;
}

function projectFiles(base) {
  const config = json(checked(base, 'tsconfig.json'));
  const options = config.compilerOptions;
  assert.ok(!config.extends && !config.references && !config.files && !options.allowJs, 'review project inputs');
  assert.deepEqual(config.include, ['src/**/*'], 'review project inputs');
  assert.ok(options.rootDir === './src' && options.outDir === './dist' &&
    !['out', 'outFile', 'declarationDir', 'tsBuildInfoFile', 'generateTrace', 'generateCpuProfile'].some(k => k in options),
    'unsafe compiler output');
  const files = ['tsconfig.json'];
  function visit(dir) {
    for (const item of readdirSync(checked(base, dir), { withFileTypes: true })) {
      const file = join(dir, item.name);
      if (item.isDirectory()) visit(file);
      else if (/\.(?:[cm]?ts|tsx)$/i.test(file) || item.isSymbolicLink()) {
        checked(base, file);
        files.push(file);
      }
    }
  }
  visit('src');
  return files;
}

function checkPackage(pkg) {
  assert.equal(pkg.name, '@viyzhu/liepin-cli');
  assert.equal(pkg.type, 'module');
  assert.equal(pkg.bin.liepin, 'dist/cli/index.js');
  assert.equal(pkg.main, pkg.bin.liepin);
  assert.equal(pkg.scripts.build, 'tsc');
  assert.equal(pkg.scripts.test, 'node scripts/check-comments.mjs && node scripts/run-tests.mjs');
  assert.equal(pkg.scripts.prepublishOnly, 'npm run build');
  for (const key of Object.keys(pkg.scripts)) {
    assert.doesNotMatch(key, /^(?:(?:pre|post)(?:build|test)|(?:pre|post)?(?:install|prepare|pack|publish)|dependencies)$/i);
  }
}

const skillDir = 'skills/liepin-cli';
const preload = '.claude/skills/verify/offline.mjs';
for (const file of ['package.json', 'package-lock.json', skillDir + '/SKILL.md', preload, 'src/cli/index.ts']) checked('.', file);
const skillFiles = readdirSync(skillDir, { withFileTypes: true }).filter(entry => !entry.isDirectory()).map(entry => {
  assert.doesNotMatch(entry.name, /^\.|\.(?:key|pem|pfx)$|credential|secret|token/i, 'review skill asset first');
  const file = join(skillDir, entry.name);
  checked('.', file);
  return file;
});
const docs = ['README.md', 'AGENTS.md', '.claude/skills/verify/SKILL.md'];
for (const file of docs) checked('.', file);
const inputs = projectFiles('.');
const hygiene = ['scripts/check-comments.mjs', 'scripts/check-comments.test.mjs', 'scripts/run-tests.mjs'];
for (const file of hygiene) checked('.', file);
function* collectSupport(base, dir = '') {
  for (const item of readdirSync(join(base, dir), { withFileTypes: true })) {
    if (['node_modules', '.git'].includes(item.name) || (!dir && item.name === 'dist')) continue;
    assert.doesNotMatch(item.name, /^OneDrive/i, 'OneDrive forbidden');
    const file = join(dir, item.name);
    assert.ok(!item.isSymbolicLink(), 'unsafe link: ' + file);
    if (item.isDirectory()) {
      if (item.name === 'tmp' && !file.startsWith('src' + sep)) continue;
      checked(base, file);
      yield* collectSupport(base, file);
    } else if (/\.(?:[cm]?[jt]s|[jt]sx|css|html?|sh|bash|ya?ml)$/i.test(file)) {
      checked(base, file);
      yield file;
    }
  }
}
const support = [...collectSupport(repo)];
const pkg = json('package.json');
checkPackage(pkg);
const lock = json('package-lock.json').packages;
const versions = {};
for (const name of Object.keys({ ...pkg.dependencies, ...pkg.devDependencies })) {
  versions[name] = json(checked(deps, name + '/package.json')).version;
  assert.equal(versions[name], lock['node_modules/' + name].version, name);
}
const tsc = checked(deps, 'typescript/bin/tsc');
assert.ok(existsSync(tsc), tsc);
const doctor = { node: process.version, cli: pkg.version, versions, sources: inputs.length - 1 };
console.log(doctor);
if (mode === 'doctor') process.exit(0);

const dir = mkdtempSync(join(scratch, 'liepin-verify-'));
const proof = join(dir, 'proof.jsonl');
const root = join(dir, 'work');
const link = join(root, 'node_modules');
const home = join(root, 'home');
const temp = join(root, 'temp');
const env = {
  SystemRoot: process.env.SystemRoot, PATH: dirname(process.execPath),
  HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home,
  TEMP: temp, TMP: temp, TMPDIR: temp, VERIFY_ROOT: root,
  LIEPIN_CONFIG_DIR: join(home, 'config'), LIEPIN_USER_DATA_DIR: join(home, 'profile'),
  LIEPIN_SCREENSHOT_DIR: join(home, 'screens'), LIEPIN_SKILL_TARGET_DIR: join(home, 'skills'),
  CHROME_PATH: join(root, 'no-browser'), NODE_OPTIONS: '--import=' + pathToFileURL(join(root, preload)),
};
function log(row) {
  appendFileSync(proof, JSON.stringify(row) + '\n');
  console.log(row);
}
function run(args, code = 0, scenario = '') {
  const trace = join(root, 'trace');
  writeFileSync(trace, '');
  const result = spawnSync(process.execPath, args, {
    cwd: root, encoding: 'utf8', windowsHide: true, timeout: 180000,
    env: scenario ? { ...env, VERIFY_CASE: scenario, LIEPIN_BROWSER_REMOTE_DEBUGGING_PORT: '49199' } : env,
  });
  const calls = read(trace).trim().split('\n').filter(Boolean);
  log({ cmd: ['node', ...args].join(' ').replace(tsc, 'node_modules/typescript/bin/tsc'), scenario, exit: result.status, calls });
  if (result.error) throw result.error;
  if (args.includes('--test')) {
    const counts = Object.fromEntries([...result.stdout.matchAll(/^# (tests|pass|fail|cancelled|skipped|todo) (\d+)/gm)]
      .map(([, key, n]) => [key, Number(n)]));
    log(counts);
    if (!counts.tests || counts.pass !== counts.tests || counts.fail || counts.cancelled || counts.skipped || counts.todo) {
      throw new Error(result.stdout + result.stderr);
    }
  }
  assert.equal(result.status, code, result.stderr + result.stdout);
  assert.ok(!existsSync(join(root, 'denied')), 'unexpected network, process or page action');
  assert.ok(!existsSync(join(home, '.recruit-browser/liepin.busy.json')), 'busy lock leaked');
  return { ...result, calls };
}

function copyInputs(from, to, files) {
  for (const file of files) {
    mkdirSync(join(to, dirname(file)), { recursive: true });
    copyFileSync(checked(from, file), join(to, file));
  }
}

function checkIsolation() {
  assert.throws(() => localDir('//fixture.invalid/share'), /UNC or OneDrive/);
  assert.throws(() => localDir(join(root, 'OneDrive - fixture')), /UNC or OneDrive/);
  for (const field of ['build', 'test', 'pretest', 'preinstall']) {
    assert.throws(() => checkPackage({ ...pkg, scripts: { ...pkg.scripts, [field]: 'fixture' } }));
  }
  assert.throws(() => checkPackage({ ...pkg, bin: { liepin: 'fixture.js' } }));
  log({ rejected: ['UNC', 'OneDrive', 'bin', 'build', 'test', 'pretest', 'preinstall'] });
  const marker = join(root, 'denied');
  assert.ok(!existsSync(marker));
  writeFileSync(join(root, 'guard-test.mjs'), `
    import assert from 'node:assert/strict';
    import { ChildProcess, spawnSync, execFileSync, execSync } from 'node:child_process';
    import { lookup } from 'node:dns';
    import { resolve4 } from 'node:dns/promises';
    import { createSocket } from 'node:dgram';
    for (const fn of [spawnSync, execFileSync, execSync, lookup, resolve4, createSocket]) {
      assert.throws(() => fn(), /Offline verification forbids/);
    }
    for (const key of ['NODE_OPTIONS', 'HOME', 'LIEPIN_CONFIG_DIR', 'TEMP']) {
      const envPairs = Object.entries(process.env).filter(([k]) => k !== key).map(([k, v]) => k + '=' + v);
      assert.throws(() => ChildProcess.prototype.spawn.call(null, {file: process.execPath, envPairs}),
        /Offline verification forbids/);
    }
  `);
  assert.throws(() => run(['guard-test.mjs']), /unexpected network, process or page action/);
  assert.equal(read(marker), 'blocked\n'.repeat(10));
  unlinkSync(marker);
  log({ rejectedDespiteCaughtErrors: { syncProcess: 3, dns: 2, udp: 1, strippedEnv: 4 } });
  const supportFixture = mkdtempSync(join(temp, 'support-fixture-'));
  const included = [
    'scripts/live.mjs',
    'scripts/tmp-tools/live.mjs',
    'src/nested/tmp/deep/live.mts',
    'src/tmp/live.ts',
    'tmp-tools/live.mjs',
  ];
  const skipped = ['tmp/deep/fixture.mjs', 'scripts/tmp/deep/fixture.mjs', 'scripts/src/tmp/deep/fixture.mjs'];
  for (const entry of [...included, ...skipped]) {
    const file = join(supportFixture, entry);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, '// synthetic comment\n');
  }
  assert.deepEqual([...collectSupport(supportFixture)].map(file => file.replaceAll(sep, '/')).sort(), included);
  log({ supportFiles: included });
  const sample = join(root, 'sample');
  const src = join(sample, 'src');
  const output = join(root, 'check');
  const outside = join(root, 'outside');
  const config = join(sample, 'tsconfig.json');
  mkdirSync(src, { recursive: true });
  mkdirSync(outside);
  writeFileSync(join(outside, 'fixture.ts'), 'export {};');
  copyFileSync(join(root, 'tsconfig.json'), config);
  for (const name of ['parent', 'leaf.ts', 'hardlink.ts']) {
    const path = join(src, name);
    if (name === 'hardlink.ts') linkSync(join(outside, 'fixture.ts'), path);
    else symlinkSync(outside, path, 'junction');
    try {
      assert.throws(() => projectFiles(sample), /unsafe link/);
      if (name === 'parent') assert.throws(() => localDir(join(path, 'subdir')), /unsafe directory ancestor/);
      log({ rejectedBeforeCopy: name });
    } finally {
      unlinkSync(path);
    }
  }
  const bad = json(config);
  bad.compilerOptions.outDir = '../outside';
  writeFileSync(config, JSON.stringify(bad));
  assert.throws(() => projectFiles(sample), /unsafe compiler output/);
  assert.deepEqual(readdirSync(outside), ['fixture.ts']);
  log({ rejectedBeforeCopy: 'outDir' });
  copyFileSync(join(root, 'tsconfig.json'), config);
  for (const ext of ['mts', 'cts']) {
    const file = 'unimported.' + ext;
    writeFileSync(join(src, file), 'export const value: number = "bad";');
    copyInputs(sample, output, projectFiles(sample));
    const result = run([tsc, '-p', 'check'], 2);
    assert.ok(result.stdout.includes(file + '(1,14): error TS2322'), result.stdout);
    log({ file, error: 'TS2322' });
    writeFileSync(join(src, file), 'export const value: number = 1;');
  }
  copyInputs(sample, output, projectFiles(sample));
  run([tsc, '-p', 'check']);
  for (const ext of ['mjs', 'cjs']) assert.ok(existsSync(join(output, 'dist/unimported.' + ext)));
  log({ restored: ['mts', 'cts'] });
}

function drive() {
  const stop = join(env.LIEPIN_CONFIG_DIR, 'risk-stop.json');
  function cli(scenario, args, code, expected, error) {
    const result = run([pkg.bin.liepin, ...args, '--json'], code, scenario);
    assert.deepEqual(result.calls, expected);
    if (error) {
      assert.equal(result.stdout, '');
      assert.match(result.stderr, error);
      log({ error: result.stderr.match(error)[0] });
    } else {
      assert.equal(result.stderr, '');
      return JSON.parse(result.stdout);
    }
  }
  const recommend = ['recommend', '--jobId=42', '--limit', '1'];
  const greet = ['greet', 'fake+id', '--source=recommend', '--message=--fixture'];
  const page = ['launch', 'goto'];
  const listCalls = [...page, 'POST init', 'POST get-recommend-resumes', 'disconnect'];
  const list = [{ resume: { showName: 'Fixture', url: '/cv?resIdEncode=fake%2Bid' } }, { resume: {} }];
  const seed = value => writeFileSync(join(root, 'list.json'), JSON.stringify(value));
  cli('missing', ['greet'], 1, [], /缺少必需参数 'usercId'/);
  cli('message', ['greet', 'a'.repeat(32), '--message=--fixture'], 1,
    ['launch', 'message parsed', 'disconnect'], /发送自定义消息需要传入 resume_id/);
  const installed = cli('skill', ['skill'], 0, []);
  assert.equal(installed.target, env.LIEPIN_SKILL_TARGET_DIR);
  assert.equal(installed.files_copied, skillFiles.length);
  for (const file of skillFiles) {
    assert.deepEqual(readFileSync(join(installed.target, file.slice(skillDir.length + 1))), readFileSync(join(root, file)));
  }
  log({ verifiedSkillFiles: skillFiles.length });
  cli('auth', recommend, 2, [...page, 'POST init', 'disconnect'], /登录态已失效/);
  seed({ list: [] });
  assert.deepEqual(cli('empty', recommend, 0, listCalls), []);
  seed({ rows: list });
  cli('broken', recommend, 1, listCalls, /获取推荐候选人失败/);
  assert.ok(!existsSync(stop));
  seed({ list });
  const request = 'const resp = await fetch(fetchUrl, {';
  for (const [scenario, needle, replacement, calls, error] of [
    ['throw', request, "throw new Error('fixture-callback-threw'); " + request, [], /LPT 请求失败: fixture-callback-threw/],
    ['method', "method: 'POST'", "method: 'PUT'", ['PUT init'], /LPT 请求失败: expected POST/],
    ['body', 'body: fetchBody', "body: 'ejobId=99'", ['POST init'], /LPT 请求失败: expected ejobId=42/],
    ['url', '.lpt.recommend.get-recommend-resumes', '.broken.get-recommend-resumes',
      ['POST init', 'rejected URL'], /LPT 请求失败: unexpected LPT endpoint/],
  ]) {
    const modulePath = join(root, 'dist', scenario === 'url' ? 'toolset/recommend.js' : 'common/lpt-utils.js');
    const original = read(modulePath);
    assert.equal(original.split(needle).length, 2, 'Expected one injection point: ' + needle);
    try {
      writeFileSync(modulePath, original.replace(needle, replacement));
      cli(scenario, recommend, 1, [...page, ...calls, 'disconnect'], error);
      assert.ok(!existsSync(stop));
    } finally {
      writeFileSync(modulePath, original);
    }
    assert.equal(read(modulePath), original);
  }
  const rows = cli('restored', recommend, 0, listCalls);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].resume_id, 'fake+id');
  assert.equal(rows[0].name, 'Fixture');
  log({ count: rows.length, resume_id: rows[0].resume_id });
  for (const scenario of ['limit', 'captcha']) {
    env.LIEPIN_CONFIG_DIR = join(home, scenario);
    const path = join(env.LIEPIN_CONFIG_DIR, 'risk-stop.json');
    const limit = scenario === 'limit';
    cli(scenario, greet, 3, [...page, ...(limit ? ['POST resume-view'] : []), 'disconnect'],
      limit ? /每日简历浏览上限/ : /安全验证页/);
    const record = read(path);
    const status = cli(scenario, ['risk'], 0, []);
    assert.equal(status.blocked, true);
    assert.equal(status.command, 'greet');
    assert.equal(status.stoppedAt, JSON.parse(record).stoppedAt);
    cli(scenario, greet, 3, [], /本地停止记录阻止/);
    assert.equal(read(path), record);
    log({ scenario, blocked: true, firstRecordUnchanged: true });
  }
}

console.log(proof);
let failure;
try {
  log(doctor);
  for (const path of [home, temp]) mkdirSync(path, { recursive: true });
  copyInputs('.', root, new Set(['package.json', ...docs, ...skillFiles, ...inputs, ...support]));
  symlinkSync(deps, link, 'junction');
  const ratchet = run([hygiene[0]]);
  assert.match(ratchet.stdout.trim(), /^PASS: comment ratchet \(\d+ comments, \d+ lines, \d+ files\)$/);
  log({ ratchet: ratchet.stdout.trim() });
  run(['--test', '--test-reporter=tap', hygiene[1]]);
  run([tsc, '-p', 'tsconfig.json']);
  checkIsolation();
  const tests = readdirSync(join(root, 'dist'), { recursive: true })
    .filter(file => /\.test\.[cm]?js$/.test(file)).map(file => 'dist/' + file.replaceAll('\\', '/'));
  const core = ['common/lpt-utils', 'toolset/recommend', 'toolset/greet', 'cli/cli'].map(name => 'dist/' + name + '.test.js');
  run(['--test', '--test-reporter=tap', ...core]);
  const full = run(['--test', '--test-reporter=tap', ...tests]);
  assert.match(full.stdout, /^ok \d+ - docs: CLI and safety contracts\s*$/m);
  const properties = full.stdout.match(/^ok \d+ - seed [a-f0-9]+:/gm);
  assert.ok(properties?.length >= 7, 'missing historical property tests');
  log({ docs: true, properties: properties.length });
  drive();
  log({ passed: true });
} catch (error) {
  failure = error;
  throw error;
} finally {
  try {
    assert.equal(localDir(dir), dir);
    if (existsSync(root)) {
      localDir(root);
      if (existsSync(link)) unlinkSync(link);
      rmSync(root, { recursive: true, maxRetries: 5, retryDelay: 150 });
    }
    assert.ok(!existsSync(root));
    log({ cleaned: true });
  } catch (error) {
    if (failure) throw new AggregateError([failure, error], 'Verification and cleanup failed');
    throw error;
  }
}
