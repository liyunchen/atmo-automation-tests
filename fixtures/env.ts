/**
 * 测试环境标志位 / 跳过策略
 *
 * 默认只跑 L1 契约/模型测试。环境开关仅解锁已经包含真实动作和断言的用例；
 * 未实现的环境依赖场景必须使用 `it.todo`，禁止用空 callback 占位：
 *   NAVOS_TEST_PLATFORM=mac           允许跑 macOS 相关用例（需要 macOS Runner；在 macOS 上执行时自动视为开启）
 *   NAVOS_TEST_OAUTH_MOCK=1           允许走 mock OAuth authorize（替代真实 Google/Meta/TikTok 同意页）
 *   NAVOS_TEST_OAUTH_REAL=1           允许走真实 OAuth（依赖人工或持久 cookie）
 *   NAVOS_TEST_CLOCK_HOOK=1           允许跑控时钟用例（需要后端 /api/test/clock/advance）
 *   NAVOS_TEST_WIN_AUTOMATION=1       允许跑 pywinauto 桥用例（需要 Win 镜像）
 *   NAVOS_TEST_VISUAL_BASELINE=1      允许跑视觉基线 / 性能 P95 用例
 *   NAVOS_TEST_PERF=1                 允许跑性能采样用例
 *   NAVOS_TEST_DECISION_FROZEN=1      允许跑「待确认策略」用例（仅在策略冻结后打开）
 *   NAVOS_TEST_API_LIVE=1             允许对真实测试服打接口（积分支付接口自动化，需可达测试环境）
 *   NAVOS_TEST_STRIPE_CONFIRM=1       允许跑需要 Stripe 卡确认/回调到账的链路（需 confirm 桥或 webhook 注入）
 *   NAVOS_TEST_FAULT_INJECT=1         允许跑故障/混沌注入用例（崩溃/断DB/ChangeBalance失败/事务回滚/webhook重放并发）
 *   NAVOS_TEST_LEDGER_RECON=1         允许跑积分余额/流水查询 + 对账扫描用例（需后端对账与流水接口）
 */

const truthy = (value: string | undefined): boolean => value === "1" || value === "true";
const activeLayer = (process.env.NAVOS_TEST_LAYER ?? "L1").toUpperCase();
const isApiLayer = activeLayer === "L3";

export const testEnv = {
  platformMacEnabled: process.env.NAVOS_TEST_PLATFORM === "mac" || process.platform === "darwin",
  oauthMockEnabled: truthy(process.env.NAVOS_TEST_OAUTH_MOCK),
  oauthRealEnabled: truthy(process.env.NAVOS_TEST_OAUTH_REAL),
  clockHookEnabled: truthy(process.env.NAVOS_TEST_CLOCK_HOOK),
  winAutomationEnabled: truthy(process.env.NAVOS_TEST_WIN_AUTOMATION),
  visualBaselineEnabled: truthy(process.env.NAVOS_TEST_VISUAL_BASELINE),
  perfEnabled: truthy(process.env.NAVOS_TEST_PERF),
  decisionFrozen: truthy(process.env.NAVOS_TEST_DECISION_FROZEN),
  apiLiveEnabled: isApiLayer && truthy(process.env.NAVOS_TEST_API_LIVE),
  stripeConfirmEnabled: isApiLayer && truthy(process.env.NAVOS_TEST_STRIPE_CONFIRM),
  faultInjectEnabled: isApiLayer && truthy(process.env.NAVOS_TEST_FAULT_INJECT),
  ledgerReconEnabled: isApiLayer && truthy(process.env.NAVOS_TEST_LEDGER_RECON),
};

export type SkipCondition =
  | "macOS-only"
  | "oauth-real"
  | "clock-hook"
  | "win-automation"
  | "visual-baseline"
  | "perf"
  | "decision-pending"
  | "third-party-ui"
  | "system-dialog"
  | "api-live"
  | "stripe-confirm"
  | "fault-inject"
  | "ledger-recon";

const SKIP_REASONS: Record<SkipCondition, string> = {
  "macOS-only": "仅 macOS Runner 执行（当前非 macOS 或未设置 NAVOS_TEST_PLATFORM=mac）",
  "oauth-real": "需 mock authorize 桩或人工冒烟（NAVOS_TEST_OAUTH_MOCK=1）",
  "clock-hook": "需后端控时钟接口（NAVOS_TEST_CLOCK_HOOK=1）",
  "win-automation": "需 pywinauto / Windows 镜像（NAVOS_TEST_WIN_AUTOMATION=1）；macOS 上不适用，需改用 AppleScript/Accessibility 方案",
  "visual-baseline": "需视觉基线/截图人审（NAVOS_TEST_VISUAL_BASELINE=1）",
  perf: "需稳定 perf 流水线（NAVOS_TEST_PERF=1）",
  "decision-pending": "策略待确认，先冻结口径再启用（NAVOS_TEST_DECISION_FROZEN=1）",
  "third-party-ui": "第三方真实 UI（SmartScreen / 同意页等），UI 可能漂移",
  "system-dialog": "系统级授权弹窗，需 pywinauto",
  "api-live": "需可达测试服打真实接口（NAVOS_TEST_API_LIVE=1 + 有效 token）",
  "stripe-confirm": "需 Stripe 卡确认/回调到账（NAVOS_TEST_STRIPE_CONFIRM=1，依赖 confirm 桥或 webhook 注入）",
  "fault-inject": "需后端故障/混沌注入钩子（NAVOS_TEST_FAULT_INJECT=1，崩溃/断DB/事务回滚/webhook重放并发）",
  "ledger-recon": "需后端积分流水查询+对账扫描接口（NAVOS_TEST_LEDGER_RECON=1）",
};

export function shouldRun(condition: SkipCondition): boolean {
  switch (condition) {
    case "macOS-only":
      return testEnv.platformMacEnabled;
    case "oauth-real":
      return testEnv.oauthMockEnabled || testEnv.oauthRealEnabled;
    case "clock-hook":
      return testEnv.clockHookEnabled;
    case "win-automation":
    case "system-dialog":
      return testEnv.winAutomationEnabled;
    case "visual-baseline":
      return testEnv.visualBaselineEnabled;
    case "perf":
      return testEnv.perfEnabled;
    case "decision-pending":
      return testEnv.decisionFrozen;
    case "third-party-ui":
      return testEnv.oauthRealEnabled;
    case "api-live":
      return testEnv.apiLiveEnabled;
    case "stripe-confirm":
      return testEnv.apiLiveEnabled && testEnv.stripeConfirmEnabled;
    case "fault-inject":
      return testEnv.apiLiveEnabled && testEnv.faultInjectEnabled;
    case "ledger-recon":
      return testEnv.apiLiveEnabled && testEnv.ledgerReconEnabled;
    default:
      return false;
  }
}

export function skipReason(condition: SkipCondition): string {
  return SKIP_REASONS[condition];
}
