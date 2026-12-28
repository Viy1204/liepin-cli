import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const maxComments = 25;
const maxLines = 25;
const approved = {
  'scripts/analyze-capture.mjs': ['4949218de757741f2174599a'],
  'scripts/capture-search.mjs': ['4949218de757741f2174599a'],
  'src/browser/cdp_browser.ts': ['432d06beb20d694771d2c143', 'afda1af324725337298b03e0', 'a1a2632b9cb701ba3a84e82b', 'fcb2579bb2c72a758df4c21b', '5088b5257a7eb92b23d00b1a'],
  'src/cli/index.ts': ['4949218de757741f2174599a', '00149fc7f599fda42d7b9581', 'd890162446f32c6c3222a958'],
  'src/common/busy_lock.ts': ['f999d221c0179a6adfa3fd8d'],
  'src/common/lpt-utils.ts': ['3dc7f849c29ec6754c12f834', '217ec0aab3df880f60f19d8f'],
  'src/common/utils.ts': ['1a5f4d4176bbd2c6b2244494'],
  'src/toolset/chatlist.ts': ['f5e194b97aee925fcd925c16'],
  'src/toolset/chatmsg.ts': ['c91b16b9a17059ec1eba7733'],
  'src/toolset/greet.ts': ['ed4eb9b4106de5bd06b783a8', '49df22b4c78610870d27a84d'],
  'src/toolset/joblist.ts': ['4001157ba809d9a6cca42d86'],
  'src/toolset/login.test.ts': ['e4b29bd7bebc47f0bce90ce0'],
  'src/toolset/login.ts': ['fb820a1c7dc9b06359ab9f89', 'bb7978e75489fbe795793600'],
  'src/toolset/request.ts': ['3de19553024023cb46de0e25', 'b58652ac8d962a7189a04c54'],
  'src/toolset/search.ts': ['9487daadb982907144ea3c77'],
};

const lineBreak = /[\r\n\u2028\u2029]/;
const controlHeads = new Set(['if', 'while', 'for', 'with', 'catch', 'switch']);
const beforeExpression = new Set([
  'return', 'throw', 'case', 'delete', 'void', 'typeof', 'new', 'in', 'instanceof',
  'yield', 'await', 'else', 'do', 'default', 'extends'
]);

function lineEnd(source, start) {
  let end = start;
  while (end < source.length && !lineBreak.test(source[end])) end++;
  return end;
}

function blockEnd(source, start, delimiter) {
  const end = source.indexOf(delimiter, start);
  if (end < 0) throw new Error('Missing ' + delimiter + ' at offset ' + start);
  return end + delimiter.length;
}

function quotedEnd(source, start) {
  for (let i = start + 1; i < source.length; i++) {
    if (source[i] === '\\') i++;
    else if (source[i] === source[start]) return i + 1;
  }
  throw new Error('Unterminated string at offset ' + start);
}

function regexEnd(source, start) {
  let inClass = false;
  for (let i = start + 1; i < source.length && !lineBreak.test(source[i]); i++) {
    const ch = source[i];
    if (ch === '\\') i++;
    else if (ch === '[') inClass = true;
    else if (ch === ']') inClass = false;
    else if (ch === '/' && !inClass) {
      while (/[a-z]/i.test(source[i + 1] ?? '')) i++;
      return i + 1;
    }
  }
  return null;
}

function scanJsComments(source) {
  const comments = [];
  const templateBraceDepths = [];
  const controlParens = [];
  const blockBraces = [];
  const bodies = [];
  let beforeAsync = '';
  const word = /[$_\p{ID_Start}][$\p{ID_Continue}]*/uy;
  let canStartRegex = true;
  let inTemplate = false;
  let previous = '';
  let i = 0;
  if (source.startsWith('#!')) {
    i = lineEnd(source, 0);
    comments.push({ start: 0, end: i });
  }
  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];
    if (inTemplate) {
      if (ch === '\\') i += 2;
      else if (ch === '`') {
        inTemplate = false;
        canStartRegex = false;
        previous = 'value';
        i++;
      } else if (ch === '$' && next === '{') {
        templateBraceDepths.push(0);
        inTemplate = false;
        canStartRegex = true;
        previous = '(';
        i += 2;
      } else i++;
      continue;
    }
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (ch === '/' && (next === '/' || next === '*')) {
      const end = next === '/' ? lineEnd(source, i + 2) : blockEnd(source, i + 2, '*/');
      comments.push({ start: i, end });
      i = end;
      continue;
    }
    if (ch === '`') {
      inTemplate = true;
      i++;
      continue;
    }
    if (ch === '"' || ch === "'") {
      i = quotedEnd(source, i);
      previous = 'value';
      canStartRegex = false;
      continue;
    }
    if (ch === '/' && canStartRegex) {
      const end = regexEnd(source, i);
      if (end !== null) {
        i = end;
        canStartRegex = false;
        previous = 'value';
        continue;
      }
    }
    word.lastIndex = i;
    const token = word.exec(source);
    if (token) {
      const name = token[0];
      const member = previous === '.' || previous === '#';
      if (name === 'async') beforeAsync = previous;
      if (!member && (name === 'function' || name === 'class')) {
        const left = previous === 'async' ? beforeAsync : previous;
        bodies.push({
          parens: controlParens.length, braces: blockBraces.length,
          declaration: ['', ';', '}', '{', 'default', 'export', 'declare', 'abstract'].includes(left),
        });
      }
      canStartRegex = !member && (beforeExpression.has(name) ||
        (name === 'of' && controlParens.at(-1) === 'for' && !canStartRegex));
      previous = member ? 'value' : previous === 'for' && name === 'await' ? 'for' : name;
      i = word.lastIndex;
      continue;
    }
    if (source.startsWith('...', i)) {
      i += 3;
      canStartRegex = true;
      previous = '...';
      continue;
    }
    if ([';', ':', ','].includes(ch) && bodies.at(-1)?.parens === controlParens.length &&
        bodies.at(-1).braces === blockBraces.length) bodies.pop();
    if (ch === '(') {
      controlParens.push(controlHeads.has(previous) ? previous : '');
      canStartRegex = true;
    } else if (ch === ')') {
      canStartRegex = Boolean(controlParens.pop());
    } else if (ch === '{') {
      if (templateBraceDepths.length) templateBraceDepths[templateBraceDepths.length - 1]++;
      const body = bodies.at(-1);
      if (body && body.parens === controlParens.length && body.braces === blockBraces.length) {
        blockBraces.push(bodies.pop().declaration);
      } else {
        blockBraces.push(['', ')', ';', '{', '}', 'else', 'do', 'try', 'finally'].includes(previous));
      }
      canStartRegex = true;
    } else if (ch === '}') {
      if (templateBraceDepths.at(-1) === 0) {
        templateBraceDepths.pop();
        inTemplate = true;
      } else {
        if (templateBraceDepths.length) templateBraceDepths[templateBraceDepths.length - 1]--;
        canStartRegex = blockBraces.pop() ?? false;
      }
    } else if ((ch === '+' || ch === '-') && next === ch) {
      i++;
    } else if (ch !== '!') {
      canStartRegex = ch !== ']' && ch !== '.' && !/[0-9]/.test(ch);
    }
    previous = ch;
    i++;
  }
  if (inTemplate || templateBraceDepths.length) throw new Error('Unterminated template');
  return comments;
}

function scanShellComments(source) {
  const comments = [];
  const heredocs = [];
  let arithmetic = 0;
  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    if (ch === '\n' && heredocs.length) {
      for (const { delimiter, tabs } of heredocs) {
        for (;;) {
          const start = i + 1;
          if (start >= source.length) throw new Error('Unterminated heredoc ' + delimiter);
          i = lineEnd(source, start);
          const line = source.slice(start, i);
          if ((tabs ? line.replace(/^\t+/, '') : line) === delimiter) break;
        }
      }
      heredocs.length = 0;
    } else if (ch === '\\') {
      i++;
    } else if (ch === "'") {
      i = blockEnd(source, i + 1, "'") - 1;
    } else if (ch === '"') {
      i = quotedEnd(source, i) - 1;
    } else if (ch === '#' && (!i || /[\s;()|&<>]/.test(source[i - 1]))) {
      const end = lineEnd(source, i);
      comments.push({ start: i, end });
      i = end - 1;
    } else if (source.startsWith('((', i) && !arithmetic) {
      arithmetic = 2;
      i++;
    } else if (arithmetic) {
      if (ch === '(') arithmetic++;
      if (ch === ')') arithmetic--;
    } else if (source.startsWith('<<<', i)) {
      i += 2;
    } else if (source.startsWith('<<', i)) {
      const match = /^<<(-?)[ \t]*(?:'([^'\n]+)'|"([^"\n]+)"|\\?([\w.-]+))/.exec(source.slice(i));
      if (!match) continue;
      const [, indent, single, double, bare] = match;
      if (/^\d+$/.test(bare) && /(?:^|\n)[ \t]*\d+[ \t]*$/.test(source.slice(0, i))) continue;
      heredocs.push({ delimiter: single ?? double ?? bare, tabs: indent === '-' });
      i += match[0].length - 1;
    }
  }
  if (heredocs.length) throw new Error('Unterminated heredoc');
  return comments;
}

function scanYamlComments(source) {
  const comments = [];
  let quote = '';
  let block = null;
  let offset = 0;
  for (const line of source.split('\n')) {
    const base = offset;
    offset += line.length + 1;
    const indent = line.search(/\S/);
    if (indent < 0) continue;
    if (block) {
      block.contentIndent ??= Math.max(block.parentIndent + 1, indent);
      if (indent >= block.contentIndent) continue;
      block = null;
    }
    let atStart = true;
    let parentIndent = indent;
    for (let i = indent; i < line.length; i++) {
      const ch = line[i];
      if (quote) {
        if (quote === '"' && ch === '\\') i++;
        else if (quote === "'" && line.startsWith("''", i)) i++;
        else if (ch === quote) {
          quote = '';
          atStart = false;
        }
      } else if (ch === '#' && (!i || /\s/.test(line[i - 1]))) {
        comments.push({ start: base + i, end: base + line.length });
        break;
      } else if (atStart && (ch === "'" || ch === '"')) {
        quote = ch;
      } else if (atStart && /^[|>](?:[+-]?[1-9]?|[1-9][+-])(?:\s+#.*|\s*)$/.test(line.slice(i))) {
        const width = line.slice(i).split(/\s/, 1)[0].match(/[1-9]/);
        block = { parentIndent, contentIndent: width ? parentIndent + Number(width[0]) : null };
        atStart = false;
      } else if (!/\s/.test(ch)) {
        if (atStart && ch === '-' && /^-\s+[^|>\s]/.test(line.slice(i))) {
          parentIndent = i + 1 + line.slice(i + 1).search(/\S/);
        }
        atStart = '[{,'.includes(ch) || ((ch === ':' || (atStart && ch === '-')) && /\s/.test(line[i + 1] ?? ''));
      }
    }
  }
  if (quote) throw new Error('Unterminated YAML string');
  return comments;
}

function scanCssComments(source) {
  const comments = [];
  for (let i = 0; i < source.length; i++) {
    if (source.startsWith('/*', i)) {
      const end = blockEnd(source, i + 2, '*/');
      comments.push({ start: i, end });
      i = end - 1;
    } else if (source[i] === '\\') {
      i++;
    } else if (source[i] === '"' || source[i] === "'") {
      i = quotedEnd(source, i) - 1;
    } else if (source.slice(i, i + 4).toLowerCase() === 'url(' && !/[\w-]/.test(source[i - 1] ?? '')) {
      i += 4;
      while (/\s/.test(source[i] ?? '')) i++;
      if (source[i] === '"' || source[i] === "'") i = quotedEnd(source, i) - 1;
      else while (i < source.length && source[i] !== ')') i += source[i] === '\\' ? 2 : 1;
    }
  }
  return comments;
}

function scanHtmlComments(source) {
  const comments = [];
  let i = 0;
  while ((i = source.indexOf('<', i)) !== -1) {
    if (source.startsWith('<!--', i)) {
      const end = blockEnd(source, i + 4, '-->');
      comments.push({ start: i, end });
      i = end;
      continue;
    }
    const tag = /^<(\/?)([a-z][\w:-]*)\b/i.exec(source.slice(i));
    if (!tag) {
      i++;
      continue;
    }
    i += tag[0].length;
    while (i < source.length && source[i] !== '>') {
      const ch = source[i++];
      if (ch === '"' || ch === "'") i = blockEnd(source, i, ch);
    }
    i++;
    const name = tag[2].toLowerCase();
    if (tag[1] || !['script', 'style', 'textarea', 'title'].includes(name)) continue;
    const close = new RegExp('</' + name + '\\s*>', 'ig');
    close.lastIndex = i;
    const end = close.exec(source)?.index ?? source.length;
    if (name === 'textarea' || name === 'title') {
      i = close.lastIndex || source.length;
      continue;
    }
    const scan = name === 'script' ? scanJsComments : scanCssComments;
    for (const comment of scan(source.slice(i, end))) {
      comments.push({ start: i + comment.start, end: i + comment.end });
    }
    i = close.lastIndex || source.length;
  }
  return comments;
}

const scanners = new Map([
  ...['js', 'cjs', 'mjs', 'ts', 'cts', 'mts', 'tsx', 'jsx'].map(ext => [ext, scanJsComments]),
  ['css', scanCssComments], ['html', scanHtmlComments], ['htm', scanHtmlComments],
  ['sh', scanShellComments], ['bash', scanShellComments],
  ['yaml', scanYamlComments], ['yml', scanYamlComments],
]);

function scanner(file) {
  return scanners.get(extname(file).slice(1).toLowerCase());
}

export function* sourceFiles(root, dir = '') {
  for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
    if (['.git', 'node_modules'].includes(entry.name) || (!dir && entry.name === 'dist')) continue;
    const file = dir ? dir + '/' + entry.name : entry.name;
    if (entry.isSymbolicLink()) throw new Error('Unexpected link: ' + file);
    if (entry.isDirectory()) yield* sourceFiles(root, file);
    else if (entry.isFile() && scanner(file)) yield file;
  }
}

export function scanComments(file, source) {
  const scan = scanner(file);
  if (!scan) throw new Error('Unsupported source: ' + file);
  return scan(source).map(({ start, end }) => ({
    text: source.slice(start, end),
    line: source.slice(0, start).split(lineBreak).length,
  }));
}

export function inspect(file, source) {
  const allowed = new Set(approved[file]);
  const comments = scanComments(file, source.replaceAll('\r\n', '\n'));
  let lines = 0;
  for (const { text, line } of comments) {
    lines += text.split(lineBreak).length;
    const hash = createHash('sha256').update(text).digest('hex').slice(0, 24);
    if (!allowed.delete(hash) || (text.startsWith('#!') && line !== 1)) {
      throw new Error(file + ':' + line + ': unapproved comment');
    }
  }
  if (allowed.size) throw new Error(file + ': remove unused approvals and lower the limits');
  return { count: comments.length, lines };
}

export function check(root) {
  let count = 0;
  let lines = 0;
  const files = new Set(sourceFiles(root));
  for (const file of Object.keys(approved)) {
    if (!files.has(file)) throw new Error('Stale approvals: ' + file);
  }
  for (const file of files) {
    const stats = inspect(file, readFileSync(join(root, file), 'utf8'));
    count += stats.count;
    lines += stats.lines;
  }
  if (count !== maxComments || lines !== maxLines) {
    throw new Error('Review comment limits: ' + count + '/' + maxComments + ' comments, ' + lines + '/' + maxLines + ' lines');
  }
  return 'PASS: comment ratchet (' + count + ' comments, ' + lines + ' lines, ' + files.size + ' files)';
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(check(process.cwd()));
}
