# liepin-cli 协作规则

本仓面向猎聘招聘者端。命令定义以 `src/cli/commands.ts` 注册表和各命令的 args 为准，参数与环境变量见 [README](README.md)，用户授权和批量操作边界见[随包技能](skills/liepin-cli/SKILL.md)。历史发布说明、验收记录与 experiments 是特定版本的证据，不能当作当前操作步骤。

## 改动和验证

- TypeScript ESM，2 空格缩进，最小改动。函数 lowerCamelCase，类型 PascalCase，常量 UPPER_SNAKE_CASE。错误保留原始类别，不吞错，不打印凭证、候选人资料或原始抓包。
- 提交前在隔离环境完成构建与全量测试。按[离线验收](.claude/skills/verify/SKILL.md)先审副作用，再用本机依赖执行 doctor 和 run。只用虚构夹具，不碰真实账号、浏览器、停止记录或用户目录。维护命令时同步检查 README 和随包技能。
- 页面回调经 tsc 编译，在主文档默认 world 执行，数据走实参（JSON 值或顶层 undefined），不能捕获 Node 闭包。导航或断连时不重放回调。保持页面操作间隔，不取消翻页与操作等待。

## 不可破坏的边界

- 退出码 0 正常返回，仍需检查 success 和 confirmed。1 一般错误，2 登录失效，3 风控或页面失效。无说明无数据的裸 flag=0、简历浏览上限（含软限流）和安全验证页按 3 停止，普通超时不能直接判为风控。诚猎通和普通账号共用停止规则，权益显示不限也不能继续试探。
- 退出码 3 保留首次本地停止记录，后续页面命令在探测浏览器前被拦截，`login --force` 也不能绕过。保留现场，不自动重试、刷新、重登或重发。用 `liepin risk --json` 查看，只有用户人工核验后才能执行 `liepin risk --clear`，清除不代表平台解除限制。任何未确认触达都待人工核对。
- 默认有头、保留真实 UA、跨命令常驻。自管进程并用 puppeteer.connect，Windows 默认经 WMI 脱离调用方 Job Object。不要改为 puppeteer.launch 或只依赖 detached。保留无头模式的虚拟屏参数。端口默认 53471，模式按运行实例判定。命令结束只断 CDP，显式 quit 会关闭浏览器，会话 Cookie 可能失效。
- login 优先复用有效会话，只在需要人工登录时把无头实例切成有头。默认 24 小时最多 3 次交互登录。人工登录可等待安全验证，但空白页或会话失效仍须立即停止，PageUnavailableError 原样传播。
- 生产路径用 RecruitPageSession 按需执行 CDP，不创建 Puppeteer Page，不订阅 Runtime、console、Log、Performance 或 Debugger 事件。主页面清空为 about:blank 后即使恢复也不得继续。
