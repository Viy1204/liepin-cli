---
name: liepin-cli
description: >-
  猎聘自动化 CLI 工具。当用户提到猎聘、liepin、招聘自动化、候选人管理、
  人才搜索、自动打招呼等功能时，使用此 skill。
---

# 猎聘 CLI (`liepin-cli`)

## 功能概述

liepin-cli 是猎聘招聘者端（lpt.liepin.com）自动化命令行工具，支持：
- 人才搜索和筛选
- 简历详情查看
- 候选人管理（推荐 / 人才库）
- 聊天列表与聊天记录
- 职位列表浏览

## 浏览器默认有头（看得见窗口）

浏览器**默认有头**（2026-09-21 起，此前默认无头）。屏幕上会出现窗口、会抢一下键盘焦点，
这是**正常的，不是故障**。

**❗别为了「不打扰用户」擅自改走无头。** 无头 Chrome 的 User-Agent 里带 `HeadlessChrome/<ver>`，
等于每个请求都自报「我是自动化工具」——本 CLI 刻意不覆盖 UA（伪造 UA 与 Client Hints 矛盾，
是更糟的指纹），绕不过去。BOSS 侧因此被限过 web 端登录；猎聘侧 2026-09-20 实测连续无头调用后
账号被判「行为异常」、302 到验证页、业务接口静默拦截。用户明确要求才设 `LIEPIN_HEADLESS=true`。

浏览器还**跨命令常驻**（占固定端口 53471，命令结束只断 CDP），下条命令复用同一只、同一登录态。

- **不想让窗口抢焦点** → 用 DSH 的「招聘浏览器」面板（实时画面推到 Web UI，能看能点，不抢焦点），
  而不是改无头
- **用户明确要求隐藏** → `LIEPIN_HEADLESS=true liepin <cmd>`，并告知上面的风控代价
- **换了变量没生效？** 端口上已有实例会被复用。先 `liepin quit`，下条命令才会按新模式重启
- **释放内存** → `liepin quit`（登录态保留，下条命令自动重新拉起）
- **查在跑的是什么模式** → `curl http://127.0.0.1:53471/json/version`，UA 含 `HeadlessChrome` 即无头

## 环境要求

- Node.js ≥ 20
- Chrome/Edge 浏览器
- Windows / macOS / Linux 常见 Chrome/Edge 安装路径会自动检测；找不到浏览器时再设置 `CHROME_PATH`

## 常用命令

### 登录
```bash
# 首次使用需要登录；登录态仍有效时会直接复用，不重启浏览器、不用重新扫码
node /tmp/liepin-cli/dist/cli/index.js login

# 确实要重走一遍扫码（同时跳过 24 小时频率保护）
node /tmp/liepin-cli/dist/cli/index.js login --force
```

**不要为了"保险"反复跑 login**：每次真登录都要关掉浏览器重开 + 重新扫码，
而猎聘把「短时间内频繁重登」直接算作行为异常。24 小时内超过 3 次会被 CLI 拦下。

### 搜索人才
```bash
# 基础搜索
node /tmp/liepin-cli/dist/cli/index.js search 前端工程师

# 带筛选条件
node /tmp/liepin-cli/dist/cli/index.js search 前端工程师 --city 北京 --experience 3-5年 --salary 20-30K
```

### 查看简历

以下推荐 ID、经历年月及发送确认修复从 `0.2.10` 起提供，`0.2.9` 不包含这些修复。

```bash
# 简历详情（取 search / recommend / talent 返回的 resume_id）
liepin resume <resume_id> --json

# 聊天里的简历卡片先解析当前 resume_id，再交给 resume
liepin chatmsg <对方imId> --resolve-resume --json
```

`recommend` 的 `talentId` 和 `user_id` 都不是简历 ID；使用从推荐链接提取的 `resume_id`。
`chatmsg` 的 `card_resume_id` 保留卡片原值，不保证能用于简历详情；使用 `--resolve-resume`
返回的 `resume_id`。解析要求当前读取范围内有属于该候选人的简历卡片，缺失或身份不一致会报错。

`work_history` 包含起止年月、时长、职位名称与职责，`education_history` 包含起止年月、院校、
专业和学历。接口未提供日期时只显示已有时长；顶层 `education` 不含院校，也不证明培养形式。

### 候选人管理
```bash
# 查看推荐候选人
node /tmp/liepin-cli/dist/cli/index.js recommend

# 查看人才库
node /tmp/liepin-cli/dist/cli/index.js talent

# 向候选人打招呼（resume_id/user_id 取 search/recommend 返回值；message 仅 resume_id 可用）
node /tmp/liepin-cli/dist/cli/index.js greet <resume_id> --ejobId <职位ID> --message "您好，方便发一份作品集看看吗？"

# 打招呼之后：索要手机号 / 索要简历（必须先有会话，否则按钮不渲染）
node /tmp/liepin-cli/dist/cli/index.js request-phone <resume_id>
node /tmp/liepin-cli/dist/cli/index.js request-resume <resume_id>
```

查看简历使用 `resume`，不需要先打招呼或索要。`request-phone` / `request-resume` 会向候选人
发送请求卡片，仅在已获触达授权且确需索要时执行。已有会话不必重复 `greet`。
候选人同意后，手机号会以卡片消息落进会话，`chatmsg` 会把号码明文一并输出。

触达命令的 `success: true` 表示本次操作完成，不等于已确认发出消息。`confirmed: true` 才表示
聊天记录中有本次新增且匹配的我方消息；`confirmed: false` 需要人工核对，不能自动重发。
`greet` 在已有会话且未传 `--message` 时不发送新招呼，返回 `opened_new_chat: false`。
新开聊同时补发自定义文本时，预设招呼可能延迟出现，无法可靠区分两次发送，返回未确认；
已有会话的自定义文本才按新增消息自动确认。
自定义消息要求传 `resume_id`；`user_id + --message` 会在任何平台动作前报错。

### 聊天管理
```bash
# 查看聊天列表
node /tmp/liepin-cli/dist/cli/index.js chatlist

# 查看与某候选人的聊天记录（对方imId = chatlist 结果里的 im_id）
node /tmp/liepin-cli/dist/cli/index.js chatmsg <对方imId>
```

## 命令参数

| 命令 | 参数 | 说明 |
|------|------|------|
| `search` | `query` | 人才搜索关键词（必需） |
| | `--city` | 城市（如：北京、上海），按候选人**现居住地**过滤；期望城市看输出的 `want_city` |
| | `--experience` | 工作经验（如：3-5年） |
| | `--salary` | 薪资范围（如：20-30K） |
| | `--degree` | 学历（如：本科） |
| | `--user-status` | 求职状态，逗号多选：1离职找工作/2在职急寻/3在职暂不跳/4在校不找/5在校看机会/6在校可到岗/7离校找工作（如 `1,2,7`） |
| | `--age` | 年龄区间 `低,高`（如 `25,35`） |
| | `--page` | 页码 |
| | `--limit` | 返回条数 |
| `chatmsg` | `<oppositeImId>` / `--oppositeImId` | 对方 imId（chatlist 的 im_id，必需，二选一） |
| | `--resolve-resume` | 从目标卡片解析当前 resume_id，额外一次只读请求 |
| `resume` | `<talentId>` / `--talentId` | 简历 resIdEncode（search / recommend / talent 的 resume_id，或 chatmsg 解析值）；不要传推荐的 talentId |
| `greet` | `usercId` | 候选人 resume_id 或 user_id（search/recommend 返回值，必需） |
| | `--ejobId` | 关联职位 ID（建议传，用于权限校验与归属） |
| | `--message` | 自定义消息（传 resume_id 时可用） |
| `request-phone` | `resumeId` | 候选人 resume_id（必需，需先 greet 建会话） |
| `request-resume` | `resumeId` | 候选人 resume_id（必需，需先 greet 建会话） |
| `login` | `--timeout` | 等待扫码秒数（默认 120） |
| | `--force` | 强制重新登录，跳过复用与 24 小时频率保护，不能绕过风控停止记录 |
| `risk` | `--json` | 查看本地风控停止状态，不连接浏览器 |
| | `--clear` | 用户确认后显式解除本地停止，不代表平台限制已解除 |

## 防风控节奏（批量操作必须遵守）

猎聘对密集、机械化的操作会弹出文字点选验证码，自动化无法识别，触发后只能人工处理。以下批次与间隔是本地编排约束，不代表平台公布的安全阈值，也不保证不会触发限制。编排批量流程时严格遵守：

- **打招呼（greet）**：单个候选人之间随机间隔 **15-45 秒**；每批最多 **5 人**，批次之间间隔 **3-5 分钟**
- **索要手机号 / 简历（request-phone / request-resume）**：跟 greet 同一档节奏，且**只在同一会话里紧接着 greet 之后做**，不要对老会话批量补要
- **登录（login）**。不要用重登当通用修复。默认复用登录态，24 小时内最多 3 次交互式登录。`--force` 只跳过本地登录频率限制，不能解除风控停止。
- **搜索（search）**：CLI 内部翻页已带随机间隔，但不要在短时间内反复变换关键词连续搜索
- **一般错误连续失败 2 次即停**。不要换参数继续试探。退出码 3 的安全异常在首次出现时就停止全部自动化。
- **风控停止记录**。当前源码遇到退出码 3 会保存首次停止记录，后续业务命令及 `login --force` 都会在连接浏览器前被拦下。验证码消失、重启进程或 `quit` 都不会自动解除记录。可用 `liepin risk --json` 查看本地状态，不访问猎聘。
- **恢复由用户决定**。保留现有浏览器，由用户检查验证页并遵守平台限制。确认可以恢复后，由用户显式执行 `liepin risk --clear`。Agent 不得自行清除记录、自动重登或继续本轮批量操作。清除本地记录不代表平台限制已解除，也不重试前一条命令。
- **`{"flag":0}` 不是权益问题**。业务接口只回一个没有 msg 的 `{"flag":0}` 时，停止自动化，不查权益后换参数重试，不以重登恢复。保留现场供用户核验。
- **退出码可判别**。`1` 为一般错误，`2` 为登录态失效，`3` 为风控或安全异常。编排脚本按退出码分支，不解析报错文案。普通网络超时不能单独证明账号被限制。

风控停止记录和 `risk` 命令从 `0.2.11` 起随 npm 包提供。

## 故障排除

### Chrome 未找到（自动检测失败时）
```bash
export CHROME_PATH="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
```

### 登录失败
1. 确保 Chrome 已安装
2. 检查网络连接
3. 尝试手动登录后再使用 CLI

### 提示「检测到您当前网络地址在境外」
猎聘封境外 IP。先关闭 VPN / 代理（含 Outline、Clash TUN 模式等整机隧道），或将
`*.liepin.com` 分流为直连后重跑命令。**不要**为了"防检测"挂代理——代理正是被封主因。

### 被检测为自动化
- 停止本轮自动化，保留浏览器供用户检查。
- 退出码 3 按风控停止流程处理，不以增加间隔后重试代替停止。
- 页面变为 about:blank 或操作中断连时，涉及发送的结果待人工核验，不自动重发。升级不保证消除所有页面失效问题。

## 项目位置

源代码：`https://github.com/Viy1204/liepin-cli`

## 相关命令

- `liepin help` - 显示帮助信息
- `liepin login` - 登录猎聘账号
- `liepin search` - 搜索人才
- `liepin resume` - 查看简历详情
- `liepin chatlist` - 查看聊天列表
- `liepin chatmsg` - 查看与某候选人的聊天记录
- `liepin recommend` - 查看推荐候选人
- `liepin talent` - 查看人才库
- `liepin joblist` - 查看职位列表
- `liepin greet` - 向候选人打招呼（支持 resume_id + 自定义消息）
- `liepin request-phone` - 向候选人索要手机号
- `liepin request-resume` - 向候选人索要简历
- `liepin risk --json` - 查看本地风控停止状态
- `liepin risk --clear` - 用户确认后解除本地停止
- `liepin quit` - 关掉常驻浏览器（登录态保留，风控停止记录保留）
