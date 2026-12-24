---
name: verify
description: 离线验收 liepin-cli 的真实命令行解析、推荐列表、打招呼前的风控停手与跨进程停止记录。修改 CLI、LPT、浏览器边界或发布前回归时使用。
---

# liepin-cli 离线验证

先审阅本次变动和 `src/**/*.test.ts` 的副作用，尤其是网络、子进程、文件和配置读取。只用可信本地依赖、虚构数据和新沙箱。禁止下载、安装、发布、外发、持久任务、读取密钥或 .env、访问 OneDrive、生产锁、真实账号/候选人或常驻浏览器。不要单独执行下表业务命令、login、quit、抓包或清除真实停止记录。dry-run 不能证明零副作用。

## 自检与执行

从仓库根目录运行，使用原生 Node（本机验证 v24，助手要求 ≥22，无 NODE_OPTIONS）。已有本地 node_modules 时可省略最后的路径参数。独立工作树可只读复用相邻主仓的依赖，如下。自检不写文件，校验入口、构建与测试脚本、生命周期钩子、必要文件和锁定的直接依赖版本。缺失或不匹配就停下报告。不执行 npm 或发布钩子。

```powershell
node .claude/skills/verify/verify.mjs doctor ../liepin-cli/node_modules
if ($LASTEXITCODE -ne 0) { throw 'doctor failed' }
node .claude/skills/verify/verify.mjs run ../liepin-cli/node_modules
if ($LASTEXITCODE -ne 0) { throw 'verification failed' }
```

先校验仓库、依赖、系统临时目录的真实路径和上层目录，拒绝 UNC、OneDrive、链接及仓内临时目录。`run` 在仓外 `%TEMP%/liepin-verify-*/work` 复制源码、包描述、tsconfig 和随包技能顶层文件，临时链接本地依赖。HOME、配置、浏览器目录、技能安装目标和临时文件均在沙箱中。驱动使用虚拟端口 49199。已有单测断言默认 53471 或设置 53599，仅在 mock 下执行，无端口探测或占用。

子进程预载 `offline.mjs` 拒绝真实 fetch、TCP、监听、DNS、UDP 和同步进程调用。仅允许异步启动保留预载与沙箱环境的 Node。隔离自测用无效实参和内存环境模拟十次违规，子进程捕获异常后仍须被父进程拒绝。仅该自测核对并移除自己的十条标记，其他违规一律失败。保护针对已审阅的 Node API，不能替代系统隔离或副作用审查。

复制前逐级检查输入与临时目录，拒绝软链、junction、多硬链接文件和越界编译输出。按当前 `src/**/*` 收录 .ts、.tsx、.mts、.cts。自检遇到不支持的配置应停下复核。先用本地 `tsc -p tsconfig.json` 严格构建，再在沙箱小项目测试文件位和父目录 junction、文件硬链接、越界 outDir 均被拒绝。未导入的 .mts、.cts 各注入一次类型错误，均须退出 2 且明确命中对应文件 TS2322，恢复后退出 0 并生成 .mjs、.cjs。

用 `node --test --test-reporter=tap` 运行 CLI、LPT、推荐、打招呼四组核心测试及 dist 全部编译测试。两轮有重叠，不累加。两轮均退出 0，测试非空且全部通过才进入驱动。

## 用户路径与判据

每次以独立子进程运行新构建的 `node dist/cli/index.js`，下表均带 `--json`。假页面按生产方式序列化并执行真实 evaluate 回调和参数，提供虚构的 document、window。在页面 fetch 处核对完整 URL、POST、credentials、请求头及表单，按白名单返回虚构响应。调用记录来自实际进入假 fetch 的请求。仅运行已审阅的可信仓库代码，Node VM 不能隔离恶意代码。

| 用户动作 | 离线输入 | 必须观察到 |
| --- | --- | --- |
| `greet` | 缺位置参数 | 退出 1，提示缺 usercId，未启动页面 |
| `greet` 加 32 个 a 和 `--message=--fixture` | 在命令入口观察实参再调用原处理函数 | message 严格等于 `--fixture`，真实处理函数因 user_id 拒绝自定义消息，退出 1，无导航或请求 |
| `skill` | 沙箱安装目录 | 退出 0，目标、顶层文件数及所有副本字节均一致，不写用户技能目录 |
| `recommend --jobId=42 --limit 1` | 未登录、空列表 | 分别退出 2、0，前者止于 init，后者输出空数组 |
| 同一推荐命令 | 将 list 改名为 rows | 退出 1，无成功输出或停止记录 |
| 同一推荐命令 | 仅改沙箱 dist/common/lpt-utils.js，分别在回调内抛错、将 POST 改为 PUT、把表单职位改为 99 | 三次均退出 1，依次为零请求、仅 PUT init、仅 POST init。核对各自报错，无列表请求或停止记录 |
| 同一推荐命令 | 仅改沙箱 dist/toolset/recommend.js，把列表 URL 的 .lpt.recommend. 改为 .broken.，保留末段 | 退出 1，POST init 后拒绝完整地址，未返回列表或重试 |
| 同一推荐命令 | 在 finally 恢复并回读原编译文件，使用两条虚构记录 | 退出 0，依次 POST init、POST get-recommend-resumes，请求职位 42、数量 1，输出一条 Fixture，resume_id 解码为 fake+id |
| `greet fake+id --source=recommend --message=--fixture` | 分别模拟每日简历浏览上限、安全验证页 | 均退出 3。前者只请求一次 resume-view，后者零业务请求。均无开聊、点击、发送或重试 |
| `risk` 后再次执行上行命令 | 每个场景独立配置，沿用各自首次停止记录 | 状态退出 0 且 blocked 为真。后续命令退出 3，零启动、零请求，记录逐字不变 |

## 证据和清理

常规夹具使用不含等号的虚构 XSRF 值。在 56c34fc 上另测 `fixture=only` 时，`src/common/lpt-utils.ts` 将其拼成 `fixtureonly`，请求头校验失败。常规通过不涵盖这个已知边界。

记录控制台打印的绝对路径，用 `Get-Content -LiteralPath $proof` 回读该次 `proof.jsonl`（先将路径赋给 `$proof`）。检查命令、退出码、两轮 TAP 计数、页面调用顺序、错误摘要和停止状态。每次检查 busy 文件无残留。成功须有 passed 和 cleaned 且总退出码 0。失败保留证据并报告首个异常，禁止跳过或用真人数据补测。

助手在 finally 中先移除自己的依赖链接，再删除本次 work，保留同级证据。异常中断时只检查该路径，确认链接与目录归属后清理，禁止按进程名或通配符清理。此验证不覆盖线上登录、浏览器渲染、实际限额或送达。命令契约变化时同步维护表与夹具。
