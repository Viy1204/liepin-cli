import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';

const needle = process.argv[2];
const file = process.argv[3] || join(homedir(), '.liepin-cli', 'captures', 'latest-capture.json');
const d = JSON.parse(readFileSync(file, 'utf8'));

function skeleton(v, depth = 0) {
  if (depth > 4) return '…';
  if (Array.isArray(v)) return v.length ? [skeleton(v[0], depth + 1), `…(${v.length})`] : [];
  if (v && typeof v === 'object') {
    const o = {};
    for (const k of Object.keys(v)) o[k] = skeleton(v[k], depth + 1);
    return o;
  }
  if (typeof v === 'string') return `<str:${v.length}>`;
  return typeof v;
}

const hits = d.all.filter(c => c.url.includes(needle));
for (const c of hits) {
  console.log('\n========================================================');
  console.log(c.method, c.responseStatus);
  if (c.postData) console.log('Request body length:', c.postData.length);
  try {
    const body = JSON.parse(c.responseBody);
    console.log('--- RESPONSE SKELETON ---\n' + JSON.stringify(skeleton(body), null, 2).slice(0, 2500));
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    console.log('非 JSON 响应，长度', c.responseBody?.length ?? 0);
  }
}
if (!hits.length) console.log('没找到含', needle, '的请求');
