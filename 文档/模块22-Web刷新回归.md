# 模块 22：Web 刷新递归（2026-12-15，Asia/Shanghai）

18:41 的 W-035 在脚本包 `b01d25cf34` 上准备图片生成时失败。`enterGenMode` 先调用 `settledCredits`，等 30 秒后第一次刷新。Web 分支在第 963 行调用了 `refresh` 自身，触发 `RangeError: Maximum call stack size exceeded`。该失败点在选择模型和发送提示词之前，不能据此判断生成服务或扣费异常。

Web 现在用 Playwright 的 `page.reload` 重载当前页，等待 `domcontentloaded`，超时与 Web 导航一致。桌面端仍通过应用内路由离开再返回。W-020 积分核对、会话改名后复查、对话余额更新及 W-035～W-039 的生成前后采样共用该函数。未修改发送、计费断言或重试规则。

## 自测与交付

- 基线 `63449e0`，独立工作树 `navos-web-refresh-20261215/atmo-automation-tests`，分支 `codex/navos-web-refresh-20261215` → `release/navos-web-refresh-20261215` → `main`。
- `npx vitest run --root repo-tests model-menu.test.ts`：保留原刷新逻辑时复现同一堆栈。修复后用本机 Chromium（构建 1248）离线通过 22 项，包括余额变化后趋稳、首次刷新即稳定、刷新错误原样上抛。55 条实机用例禁用，未提交生成任务。改动文件类型检查通过；全库检查在修改前后都因 `daily-change-2026-11-03-cors.contract.test.ts` 缺少 `managed-image-attachments.js` 失败。
- Atmo 导入的 22 个文件中只有 `22-main-flow.spec.ts` 变化，78 条用例编号和标题不变。新包 SHA-256：`8a5c7f84c45b24306b85356dde28f90c4e156d6d10126d6d27b97752dcb73c5d`。
- 内网按 [部署机约定](../AGENTS.md) 由已配置的 Mac 发布。审核后将完整指纹追加到 API 和执行端连接器的 `ATMO_NAVOS_DIGESTS` 并使其生效，保留旧值。重新导入脚本目录，新建分配，确认 `Navos L5 · 8a5c7f84c4`。可先运行不发送的 W-020 验证刷新；W-035 的真实出图和扣费需另行确认并实测，旧分配不会自动切包。
