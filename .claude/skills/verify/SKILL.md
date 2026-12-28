---
name: verify
description: 离线验收 liepin-cli 的构建、命令契约、请求与跨进程风控停止。修改 CLI 或发布前回归时使用。
---

# 离线验收

先审本次改动和测试的网络、进程、文件及配置副作用。只用可信本地依赖、虚构数据和新沙箱。禁止下载、安装、发布、外发、持久任务、读取密钥或 .env、访问 OneDrive、生产锁、真实账号、候选人或浏览器。不要单独执行业务命令、登录、关闭浏览器、抓包或清除真实停止记录。dry-run 不能证明零副作用。

仓库根目录使用 CI 支持的原生 Node 20、22 或 24，不设 NODE_OPTIONS。两条命令都可追加已审阅的本地 node_modules 路径。doctor 只读检查路径、包入口、脚本、钩子、编译配置与直接依赖版本。失败立即停下，不运行 npm 钩子。

```powershell
node .claude/skills/verify/verify.mjs doctor
if ($LASTEXITCODE -ne 0) { throw 'doctor failed' }
node .claude/skills/verify/verify.mjs run
if ($LASTEXITCODE -ne 0) { throw 'verification failed' }
```

- run 在系统临时目录新建 work，检查输入链接和输出边界，复制受审文件、链接已有依赖，隔离 HOME、配置、技能目标与临时目录。offline.mjs 预载拦截网络、监听和非许可进程。隔离自检覆盖捕获后仍被拒绝的违规、路径越界、链接和未导入的编译错误。保护范围限已审阅的 Node API，VM 不能隔离恶意代码。
- 先用已有的 TypeScript 开发依赖运行注释棘轮与词法探针，再以本地 tsc 严格构建，运行核心和全量测试，两轮重叠不累加。命令与安全文档由注册表测试核对。真实 CLI 子进程只连接假页面，序列化执行回调，校验完整地址、方法、表单、含等号的 XSRF、版本头与来源。具体故障注入和调用顺序以 verify.mjs 的 drive 为准。
- 回读控制台所列 proof.jsonl，核对 ratchet 中的 PASS: comment ratchet、docs 和固定种子属性测试计数，检查 TAP 无失败、取消或跳过，推荐结果恢复正确，浏览上限与验证页均退出 3、无发送、再次运行不启动浏览器且首次记录不变。必须同时有 passed、cleaned 和总退出码 0。
- finally 先移除本次依赖链接，再清理 work，保留证据。失败报告首个异常，中断时只核对本次目录与链接归属，禁止按通配符或进程名清理。离线通过不证明线上登录、浏览器渲染、实际限额或送达。
