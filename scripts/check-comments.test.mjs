import assert from 'node:assert/strict';
import test from 'node:test';
import { inspect, scanComments } from './check-comments.mjs';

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
