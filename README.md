# Navos 自动化测试

按用途分目录。国内版与海外版共用同一套用例，靠环境变量切换（见各节命令），不复制脚本。

```
自动化测试/
├── specs/                  用例（vitest，按层级运行）
│   ├── 主流程回归/          20-desktop-e2e（桌面端 L5）、22-main-flow（Web L5）
│   ├── 接口测试/            14 积分支付 API、17 Stripe 订阅 API、18 Agent 评测（L1 离线 + L3 真实接口）
│   ├── 契约模型/            01～13、15、16、19 等 L1 契约/模型测试
│   └── 发布验收/            21 安装树只读验收（L6）
├── scripts/
│   ├── 框架/               run-layer（分层入口）、preflight、安全扫描、空用例扫描、L2 产品仓测试、Agent 评测
│   ├── 共用/               cdp.mjs（直连 Electron/浏览器的轻量 CDP 客户端）
│   ├── 主流程回归/          web_login（人工登录一次保存 profile）、web_explore（Web 可点元素探测）
│   ├── 多模态需求测试/       客户端图片/视频生成：目录抓取、界面参数、估价、真实扣费提交、报告生成
│   └── 缺陷提交/            飞书项目建缺陷（独立 Edge，端口 9223）
├── fixtures/               公共夹具：启动器（electron-app / web-app）、鉴权、mock、媒体素材、模型目录快照
├── 结果/
│   ├── 多模态需求测试/{海外版,国内版}/   扣费证据 paid-results、计划、估价与界面检查结果
│   └── 主流程回归/web探测/              页面可交互元素清单与截图
├── 文档/                   缺陷提交前自检、L5 客户端可测性需求、L2 产品仓补丁
├── config/                 Agent 评测配置
└── repo-tests/             不入产品仓的 navos-mind 迁移契约测试（由 ../../脚本/run_repo_contract_tests.sh 使用）
```

## 脚本仓库与同步

2026-12-15 更新：Navos 自动化脚本恢复使用 [GitHub 仓库](https://github.com/liyunchen/atmo-automation-tests.git) 作为唯一远端。暂不使用公司 Git。此约定只适用于独立的 `自动化测试/` 工程。

脚本改动验证通过并合入 `main` 后，默认推送至 GitHub。本机是已配置发布环境的 Mac 时，脚本验证通过并同步 GitHub 后可直接按 Atmo 内网流程部署；Windows 开发机只做开发、验证和 GitHub 同步，交由 Mac 发布。此限制只针对发布机，不影响 Windows、macOS 和 Web 执行端。涉及 Navos L5 脚本包时，部署前还需核对完整 SHA-256 与内网 API、执行端连接器的已批准指纹。

新机器执行 `git clone https://github.com/liyunchen/atmo-automation-tests.git 自动化测试`。之前切换到公司 Git 的机器须各自切回一次，在**脚本仓库根目录**执行：

```bash
git remote set-url origin https://github.com/liyunchen/atmo-automation-tests.git
git remote -v
```

确认 `origin` 的 fetch 和 push 都只有上述地址。若之前单独配置过推送地址，在脚本仓库运行 `git config --local --unset-all remote.origin.pushurl`，再核对 `git remote -v`。在工作区干净的 `main` 上运行 `git pull --ff-only origin main` 更新脚本。

## Atmo Web 首次登录（2026-12-16）

Atmo 的 Web 连接器为运行它的本机用户准备 `.navos-test-web-cn`，这不是日常浏览器的个人资料。选择配套的新版 L5 包后，首次使用或登录已失效时，请在**执行设备**弹出的测试浏览器中自行登录、扫码并选择企业，不要提前关闭窗口。最多等待 5 分钟；已有有效登录直接复用。返回配置的国内版站点并通过原有登录和页面就绪检查后，才进入所选用例。首次验证建议只选 W-001，不需要发起图片或视频生成。

只有连接器明确开启 `NAVOS_WEB_INTERACTIVE_LOGIN=1` 的有界面 Web 引导任务在套件首次启动时等待。W-002 重启验证、独立脚本预检和 11 登录检查不靠人工补登通过。登录中止不提交业务，已有待核实提交仍需先核对任务与积分。不要复制其他用户的浏览器资料或提交本地登录目录。


## 一次性准备

```bash
cd 测试产出/自动化测试
npm ci
npx playwright install chromium        # Web 回归需要
source ~/.config/navos-test/env.sh     # 数据库、华为云 LTS 凭证（只在本机，权限 600，不入库）
```

## 1. 主流程回归

### Web · 国内版（test02）

用例：`specs/主流程回归/22-main-flow.spec.ts`（Web 与桌面端共用），共 55 条，清单见 `测试产出/需求测试/主流程回归用例_Web与桌面端_国内版_test02_2026-12-09.md`。

```bash
npm run 回归:web:登录          # 首次或登录过期：弹出浏览器，人工登录后自动保存到 ~/.navos-test-web-cn
npm run 回归:web:国内版:免费    # 不扣费的用例（约 5 分钟）
npm run 回归:web:国内版         # 全量（约 35 分钟，约 2,900 积分：对话、生图、生视频、带素材生成）
npm run 回归:web:探测           # 重新探测页面可点元素 → 结果/主流程回归/web探测/
```

可选开关：`NAVOS_E2E_HIRE_LOOP=1`（数字员工聘用闭环）、`NAVOS_E2E_CLEANUP=1`（删除本轮 e2e 会话）、`NAVOS_WEB_HEADLESS=1`（无界面）。

### 桌面端 · 海外版（test01）/ 国内版（test02）

用例：`specs/主流程回归/22-main-flow.spec.ts`（与 Web 共用的 55 条，`NAVOS_L5_TARGET=desktop`）+ `specs/主流程回归/20-desktop-e2e.spec.ts`（原桌面端用例，25 条 + 7 条 todo，含资源库 10 条）。登录方式为复用已登录的 profile（不覆盖登录链路）。

```bash
# 完全退出客户端。macOS 默认复用本机已登录的 Navos 目录，无需临时模板。
npm run 回归:桌面端:海外版        # Whistle 规则切到 test01，客户端为 global 构建
npm run 回归:桌面端:国内版        # Whistle 规则切到 test02，客户端为 cn 构建
# 需要隔离目录时，退出客户端后先复制模板，再明确开启隔离。
npm run 回归:桌面端:模板          # 复制到 /tmp/navos-template
NAVOS_E2E_REAL_PROFILE=0 npm run 回归:桌面端:国内版
```

两个文件都按 `NAVOS_L5_TARGET` 切换目标：`web` 用 Chromium（`fixtures/web-app.ts`），`desktop` 启动客户端（`fixtures/electron-app.ts`）。

## 2. 多模态需求测试（客户端图片/视频生成）

脚本在 `scripts/多模态需求测试/`，客户端需以调试端口启动：

```bash
/Applications/navos.app/Contents/MacOS/navos --remote-debugging-port=9222 \
  --disable-backgrounding-occluded-windows --disable-renderer-backgrounding --disable-background-timer-throttling
```

海外版直接运行；国内版加 `NAVOS_REGION=cn`，结果分别写入 `结果/多模态需求测试/海外版|国内版/`。

| 步骤 | 命令 | 是否扣费 |
|---|---|---|
| 抓真实模型目录（测试预期的依据） | `npm run 多模态:目录:海外版` / `多模态:目录:国内版` | 否 |
| 界面参数、默认值、素材限制 | `npm run 多模态:界面:海外版` / `多模态:界面:国内版` | 否 |
| 参数组合估价扫描 | `npm run 多模态:估价:海外版` / `多模态:估价:国内版` | 否 |
| 生成扣费计划（海外） | `python3 scripts/多模态需求测试/gen_paid_plan.py` | 否 |
| 单条：配置界面 / 发送并采集证据 | `node scripts/多模态需求测试/paid.mjs prepare|submit <编号>` | submit 扣费 |
| 批量提交（断点续跑） | `RESUME=1 node scripts/多模态需求测试/paid_batch.mjs <编号...>` | 扣费 |
| 全流程 | `RESUME=1 node scripts/多模态需求测试/run_all.mjs` | 扣费 |
| 日志补查（仅海外，国内未接 LTS） | `node scripts/多模态需求测试/recheck_logs.mjs` | 否 |
| 生成报告 / 估价文档（海外） | `npm run 多模态:报告:海外版`、`python3 scripts/多模态需求测试/gen_estimate_doc.py` | 否 |

核对口径：界面预计 → 账本预扣 → 实扣与退差额 → 客户端余额接口。数据库只读（`db.mjs` 拒绝非 SELECT）。

## 3. 接口测试

```bash
npm run test:credit-pay                 # 14 积分/支付：离线请求构造
npm run test:api-live                   # 14 + 17 真实接口（需配置 NAVOS_API_* 环境变量）
npm run test:subscription-api-live      # 17 Stripe 订阅只读接口
npm run test:agent-eval:env             # 18 Agent 评测（需 Gateway 配置，见 config/）
```

## 4. 契约模型、产品仓单测、发布验收

```bash
npm test                     # L1：契约/模型测试（当前 307 passed），通过不等于产品真测通过
npm run test:unit-product    # L2：在临时 worktree 里跑产品仓测试（需本机有产品仓）
npm run test:release:mac     # L6：已安装 .app 的签名、版本、架构只读验收
```

## 5. 缺陷提交

缺陷提交到飞书项目（空间 whk32o）前先过 `文档/缺陷提交前自检.md`。脚本在 `scripts/缺陷提交/`，用独立 Edge（`--remote-debugging-port=9223 --user-data-dir=~/.navos-test-edge`）：

```bash
node scripts/缺陷提交/fp_goto.mjs                 # 打开缺陷管理 → 新建缺陷
node scripts/缺陷提交/fp_fill_bug.mjs <缺陷.json>  # 填表（标题、描述、优先级、经办人等）
node scripts/缺陷提交/fp_confirm.mjs              # 提交
```

## 注意

- 凭证只放在 `~/.config/navos-test/`（env.sh、balance-auth*.json），不要写进仓库；`npm test` 会做安全扫描。
- 主流程回归和多模态提交会真实扣积分，并留下 `e2e-` / `PT-` 标记的会话。
- `.mac-build/`（1.5G，10 月客户端构建产物）与 `.sync-openclaw*/`、`.dev-tests/`（10 月 sync/openclaw 回归数据）未纳入本次整理，仍在原处。
