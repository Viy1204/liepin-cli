import type { RecruitPage } from '../browser/recruit-page.js';
import { sleep, AuthExpiredError, RiskControlError, PageUnavailableError, RELOGIN_HINT, isAuthExpiredResponse } from './utils.js';
import { randomUUID } from 'crypto';

export const LIEPIN_LPT_API = 'https://api-lpt.liepin.com';

const RISK_CONTROL_PATTERN = /验证码|安全验证|请完成验证|操作(过于)?频繁|访问异常|存在风险|风控/;
const RESUME_LIMIT_PATTERN = /每日简历浏览上限|简历浏览上限/;

const SFROM_BY_SOURCE: Record<string, string> = {
  search: 'R_SEARCH_CONDITION',
  recommend: 'R_HOMEPAGE_RECMD',
  talent: 'R_TALENT',
  chat: 'R_CHAT',
};

const PATH_TO_SFROM: Array<[RegExp, string]> = [
  [/\/recommend(?:\/|$)/, SFROM_BY_SOURCE.recommend],
  [/\/(?:talent|resume\/apply)(?:\/|$)/, SFROM_BY_SOURCE.talent],
  [/\/chat(?:\/|$)/, SFROM_BY_SOURCE.chat],
  [/\/search(?:\/|$)/, SFROM_BY_SOURCE.search],
];

export function resolveSfrom(source?: string, pageUrl?: string): string {
  const trimmed = String(source || '').trim();
  if (trimmed) {
    const key = trimmed.toLowerCase();
    if (Object.hasOwn(SFROM_BY_SOURCE, key)) return SFROM_BY_SOURCE[key];
    if (/^R_[A-Z0-9_]+$/.test(trimmed)) return trimmed;
    throw new Error(`不支持的来源参数 --source=${trimmed}；可选：search | recommend | talent | chat`);
  }
  if (pageUrl) {
    let path;
    try {
      path = new URL(pageUrl, 'https://lpt.liepin.com').pathname;
    } catch (error) {
      if (error instanceof TypeError) return SFROM_BY_SOURCE.search;
      throw error;
    }
    for (const [pattern, code] of PATH_TO_SFROM) {
      if (pattern.test(path)) return code;
    }
  }
  return SFROM_BY_SOURCE.search;
}

export { AuthExpiredError, RiskControlError, PageUnavailableError, RELOGIN_HINT, isAuthExpiredResponse } from './utils.js';

const RISK_PAGE_URL_PATTERN = /safe\.liepin\.com|captchaPage/i;

export function isRiskPageUrl(url: string): boolean {
  return RISK_PAGE_URL_PATTERN.test(url);
}

export const RISK_PAGE_HINT =
  '猎聘出现安全异常，业务接口可能已被拦截。请立即停止自动化，不要自动重试、刷新或重登。' +
  '使用 `liepin risk --json` 查看本地停止状态，人工核验并确认允许恢复后，' +
  '才可用 `liepin risk --clear` 清除本地停止记录；这不代表猎聘已解除账号限制。';

const PAGE_BLANKED_HINT =
  '页面失效的触发原因尚未确定，请停止自动化，不要自动重试、刷新或重登。' +
  '若本次涉及发送消息或打招呼，结果待核验；请人工核对聊天记录，不要自动重发。' +
  '保留当前浏览器与登录状态，待人工检查后再决定是否恢复。';

export async function safeGoto(page: RecruitPage, url: string): Promise<void> {
  await page.goto(url, { waitUntil: 'networkidle2' });
  assertPageNotBlanked(page, '导航');
}

export function assertPageNotBlanked(page: RecruitPage, when: string): void {
  const url = page.url();
  if (url === 'about:blank' || url.startsWith('chrome-error://')) {
    throw new PageUnavailableError(`${when}时页面已被清空（当前 ${url}）。${PAGE_BLANKED_HINT}`);
  }
}

export function assertLptPageAlive(page: RecruitPage, when: string): void {
  assertPageNotBlanked(page, when);
  if (isRiskPageUrl(page.url())) {
    throw new RiskControlError(`${when}时页面被跳转到猎聘安全验证页（当前 ${page.url()}）。${RISK_PAGE_HINT}`);
  }
}

const CONTEXT_DESTROYED_PATTERN = /Execution context was destroyed|Cannot find context|Target closed|Session closed/i;

export async function lptFetch(page: RecruitPage, url: string, opts: { body?: string; clientId?: string } = {}): Promise<any> {
  const { body = null, clientId = '40156' } = opts;
  const traceId = randomUUID();

  assertLptPageAlive(page, '发起请求');

  let result: any;
  try {
    result = await page.evaluate(async (fetchUrl: string, fetchBody: string | null, fetchClientId: string, fetchTraceId: string) => {
    try {
      const xsrf = document.cookie.split(';').map(c => c.trim()).find(c => c.startsWith('XSRF-TOKEN='));
      const token = xsrf ? xsrf.slice(xsrf.indexOf('=') + 1) : '';
      let feVersion = '';
      if (typeof document.querySelectorAll === 'function') {
        const srcs = Array.from(document.querySelectorAll('script[src]'))
          .map((el: any) => String(el?.src || ''))
          .join(' ');
        const m = srcs.match(/fe[.-]?lpt[.-]?pc\/v?(\d+\.\d+\.\d+)|fe[.-]?v?(\d+\.\d+\.\d+)/i);
        feVersion = m ? (m[1] || m[2] || '') : '';
      }

      const headers: Record<string, string> = {
        'Accept': 'application/json, text/plain, */*',
        'Content-Type': 'application/x-www-form-urlencoded',
        'x-client-type': 'web',
        'x-requested-with': 'XMLHttpRequest',
        'x-xsrf-token': token,
        'x-fscp-version': '1.1',
        'x-fscp-std-info': `{"client_id": "${fetchClientId}"}`,
        'x-fscp-fe-version': feVersion,
        'x-fscp-trace-id': fetchTraceId,
        'x-fscp-bi-stat': JSON.stringify({ location: window.location.href }),
      };

      const resp = await fetch(fetchUrl, {
        method: 'POST',
        credentials: 'include',
        headers,
        body: fetchBody,
      });
      
      const text = await resp.text();
      return { ok: resp.ok, status: resp.status, text };
    } catch (e: any) {
      return { ok: false, status: 0, text: '', error: String(e?.message || e) };
    }
  }, url, body, clientId, traceId);
  } catch (e: any) {
    if (e instanceof PageUnavailableError) throw e;
    if (CONTEXT_DESTROYED_PATTERN.test(String(e?.message || e))) {
      assertPageNotBlanked(page, '请求执行');
      throw new PageUnavailableError(`请求执行中页面发生了导航（${String(e?.message || e)}）。${PAGE_BLANKED_HINT}`);
    }
    throw e;
  }

  // 页面在请求期间被清空时，已返回的数据也不能作为成功结果。
  assertLptPageAlive(page, '请求完成');

  const res = result as any;

  if (res.error) {
    throw new Error(`LPT 请求失败: ${res.error}`);
  }
  if (res.status === 401 || res.status === 403) {
    throw new AuthExpiredError(`猎聘登录态已失效（HTTP ${res.status}）。${RELOGIN_HINT}`);
  }
  if (!res.ok) {
    throw new Error(`LPT HTTP 错误: ${res.status}`);
  }
  if (res.text.trim().startsWith('<')) {
    throw new RiskControlError(`LPT 返回了 HTML（可能是反爬虫挑战）。${RISK_PAGE_HINT}`);
  }

  let data: any;
  try {
    data = JSON.parse(res.text);
  } catch (e) {
    throw new Error(`LPT JSON 解析失败: ${res.text.slice(0, 200)}`);
  }

  if (data?.flag !== 1) {
    const msg = String(data?.msg || data?.message || '');
    if (RISK_CONTROL_PATTERN.test(msg)) {
      throw new RiskControlError(`触发猎聘风控：${msg}。${RISK_PAGE_HINT}`);
    }
    if (RESUME_LIMIT_PATTERN.test(msg)) {
      throw new RiskControlError(
        `触发猎聘简历浏览上限限制：${msg}（权益面板显示「不限」时通常为反爬软限流）。${RISK_PAGE_HINT}`,
      );
    }
    if (isAuthExpiredResponse(data)) {
      throw new AuthExpiredError(
        `猎聘登录态已失效（flag=${data?.flag}${msg ? `，${msg}` : ''}）。${RELOGIN_HINT}`,
      );
    }
    // 安全页可能让业务接口只返回裸 flag=0，继续试探会加重限制。
    if (data?.flag === 0 && !msg && (data.data === undefined || data.data === null)) {
      throw new RiskControlError(
        `接口只返回了 {"flag":0}（无任何说明），这是猎聘风控拦截业务接口的典型形态。${RISK_PAGE_HINT}`,
      );
    }
  }

  return data;
}

export async function navigateToLpt(page: RecruitPage, path: string = '/recommend', waitSeconds: number = 3): Promise<void> {
  const url = `https://lpt.liepin.com${path}`;
  await safeGoto(page, url);
  await sleep(waitSeconds * 1000);
  assertLptPageAlive(page, '导航');
}

export async function readLptImId(page: RecruitPage): Promise<string> {
  const result = await page.evaluate(() => {
    const m = document.cookie.match(/(?:^|;\s*)imId_2=([^;]+)/i);
    if (m) return m[1];
    
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k) continue;
      if (k.toLowerCase().includes('imid')) {
        const v = localStorage.getItem(k);
        if (v) return v;
      }
      const v = localStorage.getItem(k) || '';
      if (v.includes('imId')) {
        const m2 = v.match(/"imId":"([^"]+)"/);
        if (m2) return m2[1];
      }
    }
    return '';
  });
  
  return result || '';
}

export interface LptResumeInfo {
  resumeId: string;
  usercId: string;
  imId: string;
  name: string;
}

export async function getResumeInfo(page: RecruitPage, resumeId: string, source?: string): Promise<LptResumeInfo> {
  const form = new URLSearchParams();
  form.set('pageParamVo', JSON.stringify({
    resIdEncode: resumeId,
    sfrom: resolveSfrom(source),
    applyId: '',
  }));

  const data = await lptFetch(page, `${LIEPIN_LPT_API}/api/com.liepin.rresume.usere.pc.resume-view`, {
    body: form.toString(),
  });

  if (data.flag !== 1) {
    throw new Error(`获取简历失败: ${data.msg || data.message || JSON.stringify(data).slice(0, 200)}`);
  }

  const vo = data.data?.resumeDetailVo;
  if (!vo?.encodeUsercId) {
    throw new Error('获取简历失败: 响应缺少 encodeUsercId');
  }

  return {
    resumeId,
    usercId: String(vo.encodeUsercId),
    imId: String(data.data?.imInfoVo?.usercImId || vo.imId || ''),
    name: vo.baseInfo?.name || '',
  };
}

export async function openResumeImPanel(page: RecruitPage, resumeId: string, source?: string): Promise<void> {
  const sfrom = resolveSfrom(source);
  await safeGoto(page, `https://lpt.liepin.com/resume/detail?resIdEncode=${encodeURIComponent(resumeId)}&sfrom=${encodeURIComponent(sfrom)}`);
  assertLptPageAlive(page, '打开简历详情');
  await page.waitForSelector('.xpath-open-im-btn', { timeout: 20000 });
  await page.click('.xpath-open-im-btn');
  await page.waitForSelector('.im-ui-textarea', { timeout: 20000 });
}
