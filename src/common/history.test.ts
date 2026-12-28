import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import type { RecruitPage } from '../browser/recruit-page.js';
import { AuthExpiredError, RiskControlError, getResumeInfo, lptFetch, resolveSfrom } from './lpt-utils.js';
import { buildSearchBody, resolveAgeRange, resolveUserStatus, search } from '../toolset/search.js';
import { parseMessageSource } from '../toolset/chatmsg.js';
import { chatlist } from '../toolset/chatlist.js';
import { resume } from '../toolset/resume.js';

function random(seed: number) {
  return (n: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor(seed / 4294967296 * n);
  };
}

function token(next: ReturnType<typeof random>) {
  const alphabet = 'ab=09+/%&?#中文';
  return Array.from({ length: 1 + next(24) }, () => alphabet[next(alphabet.length)]).join('');
}

const url = 'https://lpt.liepin.com/search';

function pageFor(reply: (body: string) => unknown): RecruitPage {
  return {
    url: () => url,
    evaluate: async (_fn: unknown, ...args: string[]) => args.length === 0
      ? url
      : { ok: true, status: 200, text: JSON.stringify(reply(args[1])) },
  } as unknown as RecruitPage;
}

test('seed aa1d905: XSRF preserves padding, internal equals and cookie boundaries', async () => {
  const next = random(0xaa1d905);
  for (let i = 0; i < 40; i++) {
    const value = token(next) + '=' + token(next) + '='.repeat(next(4));
    const parts = ['notXSRF-TOKEN=other', 'XSRF-TOKEN-X=wrong', 'other=XSRF-TOKEN=wrong'];
    if (i % 4) parts.splice(next(4), 0, 'XSRF-TOKEN=' + value);
    const cookie = parts.join(';' + ' '.repeat(next(4)));
    const version = [next(10), next(100), next(100)].join('.');
    const page = pageFor(() => null);
    let captured: Record<string, string> = {};
    page.evaluate = (fn, ...args) => runInNewContext('(' + fn + ')(...args)', {
      args, window: { location: { href: url } },
      document: { cookie, querySelectorAll: () => [{ src: '/fe-lpt-pc/v' + version + '/app.js' }] },
      fetch: (_: string, init: RequestInit) => {
        captured = init.headers as Record<string, string>;
        return { ok: true, status: 200, text: async () => '{"flag":1}' };
      },
    });
    await lptFetch(page, url);
    assert.equal(captured['x-xsrf-token'], i % 4 ? value : '');
    assert.equal(captured['x-fscp-fe-version'], version);
    assert.equal(JSON.parse(captured['x-fscp-bi-stat']).location, url);
  }
});

test('seed 640af50: limit signals stop once, auth and ordinary refusals stay distinct', async () => {
  const next = random(0x640af50);
  for (let i = 0; i < 64; i++) {
    const key = next(2) ? 'msg' : 'message';
    const flag = [-1401, -1701, 0, -1][next(4)];
    let calls = 0;
    const request = (payload: unknown) => lptFetch(pageFor(() => { calls++; return payload; }), url);
    await assert.rejects(request({ flag, [key]: token(next) + '简历浏览上限' + token(next) }), RiskControlError);
    assert.equal(calls, 1);
    await assert.rejects(request({ flag: 0 }), RiskControlError);
    await assert.rejects(request({ flag: next(2) ? -1401 : -1701 }), AuthExpiredError);
    const ordinary = { flag: 0, [key]: '无查看权限' + token(next) };
    assert.deepEqual(await request(ordinary), ordinary);
  }
});

test('seed 56c34fc: explicit source wins and resume forms preserve IDs', async () => {
  const next = random(0x56c34fc);
  const sources = ['search', 'recommend', 'talent', 'chat'];
  const codes = ['R_SEARCH_CONDITION', 'R_HOMEPAGE_RECMD', 'R_TALENT', 'R_CHAT'];
  for (let i = 0; i < 48; i++) {
    const index = next(4);
    const source = sources[index];
    const id = token(next);
    let form;
    const page = pageFor(body => {
      form = JSON.parse(new URLSearchParams(body).get('pageParamVo')!);
      return { flag: 1, data: { resumeDetailVo: { encodeUsercId: 'fixture' } } };
    });
    await getResumeInfo(page, id, ' ' + source.toUpperCase() + ' ');
    assert.deepEqual(form, { resIdEncode: id, applyId: '', sfrom: codes[index] });
    assert.equal(resolveSfrom('', 'https://lpt.liepin.com/' + source + '?from=/recommend/'), codes[index]);
    assert.equal(resolveSfrom(source, url), codes[index]);
    assert.equal(resolveSfrom('', '/resume/apply?from=' + encodeURIComponent(id)), 'R_TALENT');
    assert.throws(() => resolveSfrom(['__proto__', 'constructor', 'bad-' + id][next(3)]), /--source/);
  }
});

test('seed 364c4aa: status and age filters normalize only valid ranges and round trip form values', () => {
  const next = random(0x364c4aa);
  for (let i = 0; i < 80; i++) {
    const low = next(90);
    const high = low + 1 + next(9);
    const statuses = Array.from({ length: 1 + next(7) }, () => 1 + next(7));
    const userStatus = resolveUserStatus(statuses.join(' , '));
    const age = resolveAgeRange(' ' + low + ', ' + high + ' ');
    const key = token(next);
    const city = String(1000 + next(800));
    const body = new URLSearchParams(buildSearchBody({ key, city, age, userStatus, currentPage: i }));
    const cv = JSON.parse(body.get('cvSearchConditionInputVo')!);
    assert.deepEqual([cv.keys, cv.dqs, cv.wantDqs, cv.curPage, cv.age, cv.userStatus],
      [key, city, '', i, [low, high].join(','), statuses.join(',')]);
    assert.throws(() => resolveAgeRange(high + ',' + low), /--age/);
    assert.throws(() => resolveUserStatus(userStatus + ',' + ['constructor', '__proto__', 8 + next(50)][next(3)]), /--user-status/);
  }
});

test('seed a5e24b0: CLI string page numbers stay bounded, IDs deduplicate in encounter order', async t => {
  const next = random(0xa5e24b0);
  for (const invalid of ['0', '-1', '1.5', 'two', 'Infinity']) {
    await assert.rejects(search(pageFor(() => assert.fail('unexpected request')), { query: 'fixture', page: invalid }), /--page/);
  }
  t.mock.method(globalThis, 'setTimeout', (fn: () => void) => queueMicrotask(fn));
  for (let i = 0; i < 24; i++) {
    const start = 2 + next(30);
    const limit = i % 2 ? 1 + next(6) : 100;
    const pages: number[] = [];
    const ids = new Set<string>();
    const page = pageFor(body => {
      const cv = JSON.parse(new URLSearchParams(body).get('cvSearchConditionInputVo')!);
      pages.push(cv.curPage);
      assert.ok(pages.length <= 11, 'exceeded page cap');
      const rows = Array.from({ length: 5 }, () => {
        const id = 'candidate-' + next(10);
        ids.add(id);
        return { resIdEncode: id, resDqName: 'A', wantDq: 'B' };
      });
      return { flag: 1, data: { cvSearchResultForm: { cvSearchListFormList: rows } } };
    });
    const rows = await search(page, { query: 'fixture', page: String(start), limit });
    assert.deepEqual(pages, Array.from({ length: limit === 100 ? 11 : pages.length }, (_, n) => start - 1 + n));
    assert.deepEqual(rows.map(r => r.resume_id), [...ids].slice(0, limit));
    assert.equal(rows.length, Math.min(ids.size, limit));
    assert.ok(rows.every((r, j) => r.rank === j + 1 && r.city === 'A' && r.want_city === 'B'));
  }
});

test('seed d47df1e: chat source follows protocol, never user text', () => {
  const next = random(0xd47df1e);
  for (let i = 0; i < 80; i++) {
    const index = next(5);
    const code = [1, 200, 206, 207, 999][index];
    const bizKey = token(next);
    const ext = { extType: next(2) ? code : String(code), extBody: { bizType: 1, bizData: { bizKey } } };
    for (const msg of ['索要手机号', '同意交换简历', token(next)]) {
      const parsed = parseMessageSource(JSON.stringify({ bodies: [{ type: 'txt', msg }], ext }));
      assert.deepEqual(parsed, {
        source: ['chat', 'system', 'exchange_request', 'exchange_result', 'unknown'][index],
        ext_type: String(code), biz_type: '1', biz_key: bizKey,
      });
    }
  }
});

test('seed ed82d9f: resume history retains chronology, title and multiline duties through JSON', async () => {
  const next = random(0xed82d9f);
  for (let i = 0; i < 40; i++) {
    const workExperiences = Array.from({ length: 1 + next(5) }, (_, n) => ({
      startShow: String(2020 - n), endShow: String(2021 - n), compName: token(next),
      jobTitleName: token(next), duty: token(next) + '\n' + token(next),
    }));
    const page = pageFor(() => ({ flag: 1, data: { resumeDetailVo: { workExperiences } } }));
    const result = JSON.parse(JSON.stringify(await resume(page, { talentId: 'fixture' })));
    assert.equal(result.work_history, workExperiences.map(w =>
      w.startShow + '-' + w.endShow + ' ' + w.compName + ' / ' + w.jobTitleName + '\n' + w.duty).join('\n'));
  }
});

test('chatlist diagnoses malformed previews without logging the payload', async t => {
  t.mock.method(globalThis, 'setTimeout', (fn: () => void) => queueMicrotask(fn));
  const warning = t.mock.method(console, 'error', () => {});
  const page = pageFor(() => ({ flag: 1, data: { list: [{ lastPayload: 'private-invalid', oppositeImId: 'peer' }] } }));
  page.goto = async () => {};
  const rows = await chatlist(page, {});
  assert.equal(rows[0].im_id, 'peer');
  assert.equal(rows[0].latest_msg, '');
  assert.match(String(warning.mock.calls[0].arguments), /格式异常/);
  assert.doesNotMatch(String(warning.mock.calls[0].arguments), /private-invalid/);
});

test('malformed page URLs fall back to search without overriding an explicit source', () => {
  for (const value of ['http://[', 'https://', 'http://bad:port/recommend']) {
    assert.equal(resolveSfrom('', value), 'R_SEARCH_CONDITION');
    assert.equal(resolveSfrom('chat', value), 'R_CHAT');
    assert.throws(() => resolveSfrom('invalid', value), /--source/);
  }
});

test('bare --page and blank values fail before any page evaluation', async () => {
  for (const value of [true, false, '', '  ', '\t']) {
    const page = pageFor(() => assert.fail('unexpected request'));
    page.evaluate = async () => assert.fail('unexpected page evaluation');
    await assert.rejects(search(page, { query: 'fixture', page: value }), /--page 必须是正整数/);
  }
});
