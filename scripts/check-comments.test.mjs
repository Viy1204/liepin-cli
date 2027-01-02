import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { inspect, scanComments, sourceFiles } from './check-comments.mjs';

test('scan src and tmp-tools while skipping support tmp directories', t => {
  const root = mkdtempSync(join(tmpdir(), 'liepin-comments-'));
  t.after(() => rmSync(root, { recursive: true }));
  const included = [
    'scripts/live.mjs',
    'scripts/tmp-tools/live.mjs',
    'src/nested/tmp/deep/live.mts',
    'src/tmp/live.ts',
    'tmp-tools/live.mjs',
  ];
  const skipped = ['tmp/deep/fixture.mjs', 'scripts/tmp/deep/fixture.mjs', 'scripts/src/tmp/deep/fixture.mjs'];
  for (const path of [...included, ...skipped]) {
    const file = join(root, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, '// synthetic comment\n');
  }
  assert.deepEqual([...sourceFiles(root)].sort(), included);
});

for (const [name, file, input, expected] of [
  ['URL and escaped quotes', 'a.js', String.raw`const s = "a\"//b"; fetch('https://fixture.invalid/*'); // tail`, ['// tail']],
  ['template raw', 'a.ts', 'const x = `// /* ${1 /* real */} */`', ['/* real */']],
  ['nested templates', 'a.mjs', '`${{x: `//${ /[//]/.test(x) /* yes */ }`}.x}`', ['/* yes */']],
  ['escaped interpolation', 'a.cjs', '`\\${/* string */}` // real', ['// real']],
  ['regex class', 'a.mts', 'const r = /[/*][//]/g; /* real */', ['/* real */']],
  ['escaped regex', 'a.cts', String.raw`return /https?:\/\/[a-z]+/.test(s); // yes`, ['// yes']],
  ['control head', 'a.ts', 'if (ok(x)) /[//]/.test(x); // tail', ['// tail']],
  ['of as identifier', 'a.js', 'const of = 2; of / 2 /* yes */ / 4', ['/* yes */']],
  ['for of regex', 'a.js', 'for (x of /[//]/.exec(y)) {} // tail', ['// tail']],
  ['function expression', 'a.js', 'const f = function(){} / 2 /* yes */ / 3', ['/* yes */']],
  ['class declaration', 'a.js', 'class C {} /[//]/.test(x); // yes', ['// yes']],
  ['class expression', 'a.js', 'const C = class {} / 2 /* yes */ / 3', ['/* yes */']],
  ['division', 'a.js', 'x++ / y /* first */ / z // tail', ['/* first */', '// tail']],
  ['member keyword', 'a.ts', 'obj.return / x /* first */ / y', ['/* first */']],
  ['non-null assertion', 'a.ts', 'const n = value! / 2 /* real */ / 4', ['/* real */']],
  ['spread', 'a.ts', '[.../[//]/.exec(s)] // real', ['// real']],
  ['Unicode line endings', 'a.ts', '// a\u2028// b\u2029// c\r// d', ['// a', '// b', '// c', '// d']],
  ['YAML scalar', 'ci.yml', 'name: "a # b" # one\nkey: plain#text # two', ['# one', '# two']],
  ['YAML block', 'ci.yaml', 'run: |- # yes\n  echo "# literal"\n  # content\nnext: ok # end', ['# yes', '# end']],
  ['YAML steps', 'ci.yml', "- run: |\n    echo hi\n  name: 'it''s #ok' # yes", ['# yes']],
  ['shell expansion', 'a.sh', 'echo "${#array[@]}" foo#bar \\#ok # end', ['# end']],
  ['heredoc', 'a.bash', "cat <<'EOF' # yes\n# literal\nEOF\n# done", ['# yes', '# done']],
  ['arithmetic shift', 'a.sh', 'n=$((2 << 4)) # end', ['# end']],
  ['CSS strings and URLs', 'a.css', 'a{content:"/*a*/";background:url(https://x/*)} /* end */', ['/* end */']],
  ['HTML and attributes', 'a.html', '<a title="<!--no-->">ok</a><!--yes-->', ['<!--yes-->']],
  ['raw HTML text', 'a.html', '<textarea><!--no--></textarea><!--yes-->', ['<!--yes-->']],
  ['embedded languages', 'a.html', '<SCRIPT>const r=/[//]/; // yes\n</SCRIPT><style>/* css */</style>', ['// yes', '/* css */']],
]) {
  test(name, () => assert.deepEqual(scanComments(file, input).map(c => c.text), expected));
}

for (const [file, input] of [
  ['fake.ts', '// @ts-ignore'],
  ['fake.ts', '// @ts-expect-error TODO'],
  ['fake.ts', '/** @param {string} x */'],
  ['fake.js', '/* eslint-disable */'],
  ['fake.js', '/* @__PURE__ */'],
  ['fake.js', '/* @license fake */'],
  ['fake.js', '// Copyright anyone'],
  ['fake.css', '/* SPDX-License-Identifier: MIT */'],
  ['fake.sh', '#!/usr/bin/env node'],
  ['fake.yaml', '# guardrail: allow'],
  ['fake.html', '<!-- c8 ignore next -->'],
  ['src/cli/index.ts', '#!/usr/bin/env node --extra'],
  ['src/cli/index.ts', '#!/usr/bin/env node\n// extra'],
  ['src/cli/index.ts', '#!/usr/bin/env node\n/* more\nlines */'],
]) {
  test('reject ' + file + ' ' + JSON.stringify(input), () => {
    assert.throws(() => inspect(file, input), /unapproved comment/);
  });
}

test('count the exact approved shebang including CRLF', () => {
  assert.deepEqual(inspect('scripts/analyze-capture.mjs', '#!/usr/bin/env node\r\n'), { count: 1, lines: 1 });
});

test('fail closed on malformed literals', () => {
  for (const input of ['/*', '"oops', '`oops', '`${one']) {
    assert.throws(() => scanComments('a.js', input), /Missing|Unterminated/);
  }
});

test('reject repeated or transplanted approvals even if limits have room', () => {
  const note = '// 沿用 RiskControlError 的错误名，保持退出码 3。';
  assert.throws(() => inspect('src/common/utils.ts', note + '\n' + note), /unapproved/);
  assert.throws(() => inspect('src/common/other.ts', note), /unapproved/);
  assert.throws(() => inspect('src/common/utils.ts', ''), /unused approvals/);
});

for (const [name, file, input, expected] of [
  ['generic as', 'a.ts', 'export const x = 10 as NonNullable<number> / 2 // @ts-ignore UNAPPROVED COMMENT', ['// @ts-ignore UNAPPROVED COMMENT']],
  ['generic block', 'a.ts', 'export const x = 10 as NonNullable<number> / 2 /* UNAPPROVED BLOCK */ / 1;', ['/* UNAPPROVED BLOCK */']],
  ['satisfies', 'a.ts', 'export const x = 10 satisfies NonNullable<number> / 2 // UNAPPROVED COMMENT', ['// UNAPPROVED COMMENT']],
  ['nested generic', 'a.mts', 'const x = n as Pick<Foo, keyof Foo>["x"] / 2 /* yes */ / 3;', ['/* yes */']],
  ['Annex B', 'a.cjs', '<!-- UNAPPROVED CJS COMMENT\nmodule.exports = 1;\n--> SECOND UNAPPROVED COMMENT', ['<!-- UNAPPROVED CJS COMMENT', '--> SECOND UNAPPROVED COMMENT']],
  ['Annex B raw content', 'a.cjs', 'x(); <!-- "/*\n  --> /[\nconst r = /[/*]/; // end', ['<!-- "/*', '--> /[', '// end']],
  ['Annex B literals', 'a.cjs', 'const a = "<!--", b = /-->/; i-->0; // ok', ['// ok']],
  ['TSX closing tag', 'a.tsx', 'export const el = <div>hello</div>; // UNAPPROVED TSX COMMENT', ['// UNAPPROVED TSX COMMENT']],
  ['JSX trivia', 'a.jsx', 'const el = <div title="/*no*/"> // no {/* yes */}<b>/*no*/</b></div>; // tail', ['/* yes */', '// tail']],
  ['script closing attributes', 'a.html', '<script></script foo><!-- UNAPPROVED --><script></script>', ['<!-- UNAPPROVED -->']],
  ['unquoted apostrophe', 'a.html', "<div title=a'b><!-- UNAPPROVED --></div>'", ['<!-- UNAPPROVED -->']],
  ['unquoted double quote', 'a.htm', '<div title=a"b other = "<!--no-->"><!-- yes --></div>"', ['<!-- yes -->']],
  ['Annex B script', 'a.html', '<script>\n<!-- UNAPPROVED\nvar a = 1;\n</script>', ['<!-- UNAPPROVED']],
  ['Annex B close', 'a.html', '<script>const s = "<!--";\n  --> yes\n</script foo><!-- tail -->', ['--> yes', '<!-- tail -->']],
  ['URL argument', 'a.css', 'a { background: url( /* UNAPPROVED */ "https://example.invalid" ); }', ['/* UNAPPROVED */']],
  ['URL trivia', 'a.css', 'a{background:URL(/* one *//* two */"/* no */" /* three */)}', ['/* one */', '/* two */', '/* three */']],
  ['shell substitution', 'a.sh', "x=\"a $(echo \"b'c\")\"\n# UNAPPROVED SHELL COMMENT\necho \\'", ['# UNAPPROVED SHELL COMMENT']],
  ['nested shell substitutions', 'a.bash', 'x="$(echo "$(printf "# no")" # one\n)" # two', ['# one', '# two']],
  ['YAML anchor', 'ci.yml', 'name: probe\nrun: &cmd |\n  # literal inside anchored block scalar', []],
  ['YAML anchored step', 'ci.yml', '- &step |\n  # script text\n- next # tail', ['# tail']],
  ['YAML tagged anchor', 'ci.yaml', 'run: !!str &cmd >- # start\n  # literal\nnext: test # tail', ['# start', '# tail']],
]) {
  test(name, () => {
    assert.deepEqual(scanComments(file, input).map(c => c.text), expected);
    if (expected.length) assert.throws(() => inspect(file, input), /unapproved comment/);
    else assert.deepEqual(inspect(file, input), { count: 0, lines: 0 });
  });
}

for (const declaration of [
  'interface Foo { x: number }',
  'enum E { A = 1 }',
  'namespace N { export const a = 1; }',
  'try {} catch {}',
  'type Num = number',
]) {
  for (const regex of ['/[/*]/', '/[//]/']) {
    test('regex ' + regex + ' after ' + declaration, () => {
      const input = declaration + '\n' + regex + ".test('x');" +
        (declaration.startsWith('interface') ? '\nexport const ok: Foo = { x: 1 };' : '');
      assert.deepEqual(inspect('a.ts', input), { count: 0, lines: 0 });
      assert.throws(() => inspect('a.ts', input + ' // comment'), /unapproved comment/);
    });
  }
}
