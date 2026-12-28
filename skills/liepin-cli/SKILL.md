---
name: liepin-cli
description: 在用户授权范围内使用猎聘招聘者端 CLI 搜索人才、读取简历与聊天记录、查看职位和推荐、打招呼或索要资料。
---

# 猎聘招聘者端

使用全局命令 `liepin`，源码构建可替换为 `node dist/cli/index.js`。先用 `liepin --version` 和 `liepin --help` 确认安装能力。下列占位符需替换为实际查询值。不要泄露候选人资料、手机号、Cookie 或令牌。

## 登录与停止

- 需要 Node.js ≥ 20 和本机 Chrome、Edge 或 Chromium。自动检测失败再设置 CHROME_PATH。浏览器默认有头，跨命令复用（默认端口 53471）。未经用户明确要求和风险告知，不改为无头。改启动参数不会切换已运行实例。用户要求关闭时才用 `liepin quit`，资料目录保留，会话 Cookie 可能失效。
- `liepin login` 优先复用会话，人工等待默认 120 秒，可用 `--timeout` 调整。24 小时最多 3 次交互登录。仅用户确认确需重登时使用 `login --force`，跳过复用与频率保护，不能绕过本地停止。登录输出含进度文本。
- 退出码 0 仍要核对 success 和 confirmed，1 一般错误，2 登录失效，3 风控或页面失效。一般错误连续两次即停。普通网络超时不能证明风控，不要反复重登。
- 安全验证、页面清空、无说明无数据的裸 flag=0 或简历浏览上限（含软限流），退出码 3 首次即停止全部自动化。诚猎通和普通账号共用停止规则，不能凭权益显示不限继续操作。保留浏览器，禁止自动重试、重登或重发。涉及发送时人工核验。
- `liepin risk --json` 只查本地记录。首次停止不自动过期，重启、过验证码、quit 均不清除。只有用户人工核验后才能执行 `liepin risk --clear`。Agent 不得自行清除，清除不代表平台解除限制，也不会重试上次操作。

## 查询与标识

```bash
liepin search "前端工程师" --city 北京 --experience 3-5年 --salary 20-30K --user-status 1,2,7 --age 25,35 --limit 5 --json
liepin joblist --json
liepin recommend --jobId "<jobId>" --limit 5 --json
liepin talent --page 1 --limit 5 --json
liepin resume "<resume_id>" --source recommend --json
liepin chatlist --json
liepin chatmsg "<im_id>" --resolve-resume --json
```

- search 按现居住地过滤，期望城市见 want_city。求职状态为 1–7 的逗号多选，年龄为低,高。不要密集换词搜索。joblist 返回 jobId，recommend 默认使用当前职位，talent 为投递列表。
- 用 search、recommend 或 talent 返回的 resume_id。推荐的 talentId、user_id 与历史卡片的 card_resume_id 都不能代替它。resume 和 greet 用 `--source` 标明实际来源 search、recommend、talent 或 chat。缺省时 resume 尝试按页面推断，greet 默认 search。
- chatmsg 使用 chatlist 的对方 im_id。加 `--resolve-resume` 会额外查询当前 resume_id，目标简历卡片缺失或身份冲突则停止。卡片可能包含明文手机号。
- 直接读取简历无需打招呼。经历见 work_history 与 education_history，缺失年月不补猜，顶层 education 不证明培养形式。

## 触达需事先授权

先核对候选人、职位、动作和内容，分别取得授权。以下是独立示例，不要顺序批量执行。

```bash
liepin greet "<resume_id>" --source search --ejobId "<jobId>" --message "<已确认文本>" --json
liepin request-phone "<resume_id>" --json
liepin request-resume "<resume_id>" --json
```

- 默认招呼可用 user_id，自定义文本必须用 resume_id。已有会话不传 `--message` 不发新消息，传入则仍会尝试发送。新开聊同时补发文本时，预设招呼可能延迟到达，结果保守记为未确认。
- 索要资料依赖已有会话，发送请求卡片，不下载附件。批量编排时只在同一会话紧接授权的 greet 后索要，不对老会话批量补要。两类操作均按本地约束每人间隔 15–45 秒，每批最多 5 人，批间 3–5 分钟，不能据此推断平台限额。
- success 表示操作结果。只有本次新增且匹配的我方消息才算 `confirmed: true`。遇到 `confirmed: false`、断连或空白页，待人工核对，不自动重发。
