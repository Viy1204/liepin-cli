import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { commands as allCommands } from '../cli/commands.js';

test('所有命令名唯一', () => {
  const names = allCommands.map(c => c.name);
  const unique = new Set(names);
  assert.equal(unique.size, names.length, `重复的命令名: ${names.filter((n, i) => names.indexOf(n) !== i)}`);
});

test('每个命令都有 name / description / args / columns / func', () => {
  for (const c of allCommands) {
    assert.ok(c.name && typeof c.name === 'string', `${c.name}: name 缺失或非 string`);
    assert.ok(c.description && typeof c.description === 'string', `${c.name}: description 缺失或非 string`);
    assert.ok(Array.isArray(c.args), `${c.name}: args 不是数组`);
    assert.ok(Array.isArray(c.columns), `${c.name}: columns 不是数组`);
    assert.equal(typeof c.func, 'function', `${c.name}: func 不是函数`);
  }
});

test('必填参数都支持位置传参', () => {
  for (const c of allCommands) {
    for (const arg of c.args) {
      if (arg.required) {
        assert.ok(arg.positional, `${c.name}.args.${arg.name} 是 required 但没有 positional=true，无法按位置传入`);
      }
    }
  }
});

test('页面准入只豁免本地管理与显式关闭命令', () => {
  assert.deepEqual(allCommands.filter(c => c.requiresPage === false).map(c => c.name).sort(), ['quit', 'risk', 'skill']);
});

test('除直接返回状态对象的 risk 外，每个命令至少有一行 columns', () => {
  for (const c of allCommands) {
    if (c.name !== 'risk') assert.ok(c.columns.length > 0, c.name);
  }
});

const load = (file: string) => readFileSync(new URL('../../' + file, import.meta.url), 'utf8').replaceAll('\r\n', '\n');
const docs = {
  readme: load('README.md'),
  skill: load('skills/liepin-cli/SKILL.md'),
  agents: load('AGENTS.md'),
  verify: load('.claude/skills/verify/SKILL.md'),
};

function checkDocs({ readme, skill, agents, verify }: typeof docs) {
  function checkOptions(name: string, text: string) {
    if (['--version', '--help', 'help'].includes(name) && !text.trim()) return;
    if (name === '<命令>' && text.trim() === '--help') return;
    const command = allCommands.find(c => c.name === name);
    assert.ok(command, '未知命令 ' + name);
    for (const [, key] of text.matchAll(/--([\w-]+)/g)) {
      assert.ok(['json', 'help', 'version'].includes(key) || command.args.some(a => a.name === key), name + ' 未声明 --' + key);
    }
  }

  const table = readme.split('## 命令与参数参考\n')[1]?.split('\n\n').find(p => p.startsWith('| 命令 |'));
  assert.ok(table, '缺少命令表');
  const names = [];
  for (const row of table.split('\n').slice(2)) {
    const [, usage, options] = row.split('|');
    const name = usage.trim().slice(1).split(/[` ]/)[0];
    checkOptions(name, options);
    names.push(name);
    if (['resume', 'greet'].includes(name)) assert.match(options, /`--source`/);
    if (name === 'risk') assert.match(options, /`--clear`/);
  }
  assert.deepEqual(names.sort(), allCommands.map(c => c.name).sort());
  for (const text of [readme, skill, agents]) {
    assert.doesNotMatch(text, /自动清除停止记录|可以自动重发|允许自动重试|\/tmp\/liepin-cli|登录态(?:已)?保留|尚未随 npm 发布|已发布版本为/);
    for (const phrase of ['简历浏览上限', '软限流', '诚猎通和普通账号共用停止规则', '退出码 3',
      'liepin risk --json', '只有用户人工核验后才能执行 `liepin risk --clear`', '会话 Cookie 可能失效']) {
      assert.ok(text.includes(phrase), '缺少安全约束 ' + phrase);
    }
    for (const [, name, args] of text.matchAll(/^[ \t]*liepin[ \t]+(\S+)(.*)$/gm)) checkOptions(name, args);
    for (const [, name, args] of text.matchAll(/`liepin[ \t]+([^\s`]+)([^`\n]*)`/g)) checkOptions(name, args);
  }
  for (const text of [readme, skill]) {
    assert.match(text, /confirmed: false/);
    assert.match(text, /不(?:要)?自动重发/);
  }
  for (const mode of ['doctor', 'run']) assert.ok(verify.includes('node .claude/skills/verify/verify.mjs ' + mode + '\n'));
  assert.match(verify, /、含等号的 XSRF、/);
  assert.doesNotMatch(verify, /不含等号/);
}

test('docs: CLI and safety contracts', () => checkDocs(docs));

for (const [key, before, after] of [
  ['readme', '`liepin login --timeout 300`', '`liepin login --nonexistent-flag 300`'],
  ['readme', '| `risk` |', '| `quit` |'],
  ['readme', '`--jobId`、`--limit`', '`--jobid`、`--limit`'],
  ['readme', '`--source` |', '`--json` |'],
  ['readme', '简历浏览上限', '权益不足'],
  ['skill', 'liepin chatmsg', 'liepin collect'],
  ['skill', '--resolve-resume', '--resolveResume'],
  ['skill', '只有用户人工核验后才能', 'Agent 可自行'],
  ['agents', '退出码 3', '退出码 1'],
  ['agents', '会话 Cookie 可能失效', '登录态保留'],
  ['verify', 'verify.mjs run', 'verify.mjs online'],
  ['verify', '含等号的 XSRF', '不含等号的 XSRF'],
] as const) {
  test('docs: reject ' + key + ' drift in ' + before, () => {
    assert.ok(docs[key].includes(before));
    assert.throws(() => checkDocs({ ...docs, [key]: docs[key].replaceAll(before, after) }), assert.AssertionError);
  });
}

for (const example of [
  '`liepin fake-cmd --nonexistent-flag`',
  '  liepin fake-cmd --bad',
  '\tliepin search fixture --bad',
  '试用 `liepin login --nonexistent-flag 300`。',
]) {
  test('docs: reject example ' + example, () => {
    assert.throws(() => checkDocs({ ...docs, readme: docs.readme + '\n' + example }), /未知命令|未声明/);
  });
}
