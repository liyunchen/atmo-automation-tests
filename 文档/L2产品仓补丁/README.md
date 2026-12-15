# 测试基建补丁（建议开发合入；测试团队不改代码仓，这里只提供经过验证的补丁文件）

基线：`origin/sync/openclaw` @ `3643d294616`。每个补丁都已在该 commit 的临时 worktree 上 `git apply --check` 通过，并跑过受影响的测试。

| 补丁 | 作用 | 验证结果（应用前 → 应用后） |
|---|---|---|
| `01-apps-web-vitest-jsdom.patch` | `apps/web/vitest.config.ts` 的 `environment` 由 `node` 改为 `jsdom`。`client/electronApi.ts` 在模块加载期访问 `window`，node 环境下 7+ 个测试文件整体加载失败 | apps/web 全量：1362 通过 → **1545 通过**（失败 89 → 92，多出来的 3 条是原来被 `window` 遮住、现在能跑到的真实失败；总用例 1535 → 1637）；行覆盖 24.5% → 33.7% |
| `02-apps-navos-vitest-define-region.patch` | `apps/navos/vitest.config.ts` 注入 `__REGION__` / `__YUN_DEFAULTS__`（读 `region.config/global.json`），与 `electron.vite.config.ts` 构建期 define 一致 | apps/navos 全量：543 通过 / 65 失败 → **569 通过 / 39 失败**；`region.test`、`UserConfigGenerator.test`、`ExportLogService.test`、`ipc.test` 恢复 |
| `03-navos-approvals-test-rpc-env.patch` | `extensions/navos-approvals/before-tool-call.test.ts` 在 `beforeEach` 里 `vi.stubEnv` 设置 `NAVOS_RPC_PORT` / `NAVOS_RPC_TOKEN`（`isNavosCliAvailable()` 要求二者同时存在，否则整个审批闸门被旁路） | 该文件：14 失败 → **25 通过 / 0 失败** |

## 未包含（需要开发处理）
- `apps/web/package.json` 需要显式加 `"jsdom"` 到 devDependencies（根工程已有 `jsdom@30.1.1`，monorepo 检出时靠向上解析能用；apps/web 单独安装时不会有）。这会改 `apps/web/pnpm-lock.yaml`，测试侧不生成 lockfile 变更。
- `apps/web` 的 `.vue` 组件目前不在覆盖率统计内；要统计需要 `@vitejs/plugin-vue`（依赖变更）。
- `./locales/*.json`（被 gitignore，构建期拉取）导致 `i18n/*.test.ts` 在干净检出里必然失败：需要测试里 `vi.mock` 该 JSON，或 CI 先拉取文案包。
- Electron 44 的 npm 包首次 `require('electron')` 会自动下载二进制，CI 无网络或下载慢时 `apps/navos` 的部分测试会无限挂起；建议在 CI 里设 `ELECTRON_OVERRIDE_DIST_PATH` 指向空目录，或统一 `vi.mock('electron')`。
