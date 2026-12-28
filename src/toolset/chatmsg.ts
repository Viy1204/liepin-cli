import type { RecruitPage } from '../browser/recruit-page.js';
import { LIEPIN_LPT_API, lptFetch, navigateToLpt, readLptImId } from '../common/lpt-utils.js';

export interface ChatmsgOptions {
  oppositeImId: string;
  limit?: number;
  'resolve-resume'?: boolean | string;
}

const PHONE_PATTERN = /1[3-9]\d{9}/;

export function parsePayload(payload: string): string {
  try {
    const body = JSON.parse(payload || '{}').bodies?.[0];
    if (body?.type === 'txt') return body.msg || '';
    const label = body?.type ? `[${body.type}]` : '';
    const phone = PHONE_PATTERN.exec(payload || '');
    if (phone) return label ? `${label} ${phone[0]}` : phone[0];
    return label;
  } catch {
    return '';
  }
}

export interface MessageSource {
  source: 'chat' | 'exchange_request' | 'exchange_result' | 'system' | 'unknown';
  ext_type: string | null;
  biz_type: string | null;
  biz_key: string | null;
}

// 用户可手输同样的正文，消息来源只能按协议判定。
export function parseMessageSource(payload: string): MessageSource {
  const result: MessageSource = { source: 'unknown', ext_type: null, biz_type: null, biz_key: null };
  let data;
  try {
    data = JSON.parse(payload);
  } catch {
    return result;
  }

  const ext = data?.ext;
  const codes = {
    ext_type: ext?.extType,
    biz_type: ext?.extBody?.bizType,
    biz_key: ext?.extBody?.bizData?.bizKey,
  };
  for (const key of ['ext_type', 'biz_type', 'biz_key'] as const) {
    const value = codes[key];
    if (typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value))) {
      result[key] = String(value);
    }
  }

  switch (result.ext_type) {
    case '1':
      if (result.biz_type === '' || result.biz_type === '1') result.source = 'chat';
      break;
    case '200':
      result.source = 'system';
      break;
    case '206':
      result.source = 'exchange_request';
      break;
    case '207':
      result.source = 'exchange_result';
      break;
  }
  return result;
}

export async function chatmsg(page: RecruitPage, options: ChatmsgOptions): Promise<any[]> {
  const { oppositeImId, limit = 50 } = options;
  const resolveResume = options['resolve-resume'] === true || options['resolve-resume'] === 'true';

  if (!oppositeImId) {
    throw new Error('对方 imId 不能为空（取 chatlist 结果里的 im_id）');
  }

  await navigateToLpt(page, '/recommend', 3);

  const imId = await readLptImId(page);
  if (!imId) {
    throw new Error('无法读取自己的 imId，请确保已登录招聘者端');
  }

  const body = `imUserType=2&imId=${encodeURIComponent(imId)}&imApp=1&oppositeImId=${encodeURIComponent(oppositeImId)}&maxMessageId=&pageSize=${Math.min(limit, 100)}`;
  const data = await lptFetch(page, `${LIEPIN_LPT_API}/api/com.liepin.im.b.chat.chat-list`, {
    body,
    clientId: '40342',
  });

  if (data.flag !== 1) {
    throw new Error(`获取聊天消息失败: ${JSON.stringify(data).slice(0, 200)}`);
  }

  const list = data.data?.list || [];
  const cards = list.map((item: any) => {
    try {
      return JSON.parse(item.payload || '{}')?.ext?.extBody?.bizData?.resumeInfo;
    } catch {
      return undefined;
    }
  });
  let currentResumeId = '';
  if (resolveResume) {
    const targetCards = cards.filter((info: any) => info?.imId === oppositeImId);
    if (targetCards.length === 0) {
      throw new Error(`当前 ${list.length} 条聊天记录中没有属于该候选人的简历卡片，无法解析 resume_id`);
    }
    const userIds = new Set<string>();
    for (const info of targetCards) {
      if (typeof info.userId !== 'string' || !info.userId.trim()) {
        throw new Error('简历卡片缺少可解析的 userId，无法获取当前 resume_id');
      }
      userIds.add(info.userId.trim());
    }
    if (userIds.size !== 1) {
      throw new Error('同一会话的简历卡片 userId 不一致，无法解析 resume_id');
    }

    const userId = [...userIds][0];
    const resolved = await lptFetch(page, `${LIEPIN_LPT_API}/api/com.liepin.im.b.common.get-resume-id`, {
      body: `usercIdEncode=${encodeURIComponent(userId)}`,
      clientId: '40342',
    });
    if (resolved.flag !== 1) {
      throw new Error(`解析简历 ID 失败: ${resolved.msg || resolved.message || JSON.stringify(resolved).slice(0, 200)}`);
    }
    currentResumeId = typeof resolved.data === 'string' ? resolved.data.split('&')[0].trim() : '';
    if (!currentResumeId) {
      throw new Error('解析简历 ID 失败：接口 data 中没有非空的简历 ID');
    }
  }

  return list.map((item: any, index: number) => {
    const card = cards[index];
    const ts = item.msgTime ? new Date(Number(item.msgTime)) : null;
    const timeStr = ts
      ? `${ts.getFullYear()}-${String(ts.getMonth() + 1).padStart(2, '0')}-${String(ts.getDate()).padStart(2, '0')} ${String(ts.getHours()).padStart(2, '0')}:${String(ts.getMinutes()).padStart(2, '0')}`
      : '';
    return {
      sender: item.msgSendImId === imId ? '我' : '对方',
      content: parsePayload(item.payload),
      time: timeStr,
      type: item.msgType || 'txt',
      ...parseMessageSource(item.payload),
      ...(card?.resumeId ? { card_resume_id: card.resumeId } : {}),
      ...(currentResumeId && card?.imId === oppositeImId ? { resume_id: currentResumeId } : {}),
    };
  }).reverse();
}

export const chatmsgCommand = {
  name: 'chatmsg',
  description: '查看与某候选人的聊天记录（招聘端）',
  args: [
    { name: 'oppositeImId', type: 'string', required: true, positional: true, help: '对方 imId（chatlist 返回的 im_id）' },
    { name: 'limit', type: 'int', default: 50, help: '返回条数（1-100）' },
    { name: 'resolve-resume', type: 'bool', default: false, help: '从目标简历卡片解析当前 resume_id（增加一次只读请求）' },
  ],
  columns: [
    { header: '发送者', key: 'sender', width: 8 },
    { header: '内容', key: 'content', width: 60 },
    { header: '时间', key: 'time', width: 20 },
    { header: '类型', key: 'type', width: 10 },
    { header: '来源', key: 'source', width: 18 },
    { header: '简历ID', key: 'resume_id', width: 23, noTruncate: true },
    { header: '卡片历史ID', key: 'card_resume_id', width: 23, noTruncate: true },
  ],
  func: chatmsg,
};
