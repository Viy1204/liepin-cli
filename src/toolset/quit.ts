import { closeRemoteBrowser, probeRemoteHeadless, REMOTE_DEBUGGING_PORT } from '../browser/cdp_browser.js';

export async function quit(): Promise<any> {
  const headless = await probeRemoteHeadless();
  if (headless === null) {
    return {
      success: true,
      result: `没有在跑的猎聘浏览器（端口 ${REMOTE_DEBUGGING_PORT} 无响应），无需关闭`,
    };
  }

  const closed = await closeRemoteBrowser();
  return {
    success: closed,
    result: closed
      ? `已关闭猎聘浏览器（${headless ? '无头' : '有头'}，端口 ${REMOTE_DEBUGGING_PORT}）。资料目录保留，会话 Cookie 可能失效。`
      : `关闭失败：端口 ${REMOTE_DEBUGGING_PORT} 上的浏览器没有响应关闭请求，可手动结束该 Chrome 主进程。`,
  };
}

export const quitCommand = {
  name: 'quit',
  description: '关掉常驻的猎聘浏览器（会话 Cookie 可能失效）',
  args: [],
  columns: [
    { header: '结果', key: 'result', width: 80 },
  ],
  requiresPage: false,
  func: quit,
};
