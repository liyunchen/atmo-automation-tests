import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

const [raw = "L1", ...filters] = process.argv.slice(2);
const layer = raw.toUpperCase();
const node = process.execPath;
const run = (script, args = [], env = process.env) => spawnSync(node, [resolve(script), ...args], { stdio: "inherit", env }).status ?? 1;
if (!/^L[1-6]$/.test(layer)) { console.error(`未知层级：${layer}`); process.exit(2); }
let status = run("scripts/框架/preflight.mjs", [layer, ...filters]);
if (status !== 0) process.exit(status);
status = run("scripts/框架/security-scan.mjs");
if (status !== 0) process.exit(status);
status = run("scripts/框架/empty-test-scan.mjs");
if (status !== 0) process.exit(status);
if (layer === "L2") process.exit(run("scripts/框架/run-product-tests.mjs", filters));
if (layer === "L4") {
  console.error(`[${layer}] BLOCKED: 当前阶段尚无该层真实测试实现；不以空套件伪装通过。`);
  process.exit(2);
}
const env = { ...process.env, NAVOS_TEST_LAYER: layer };
const booleanFlags = [
  "NAVOS_TEST_API_LIVE", "NAVOS_TEST_AGENT_EVAL", "NAVOS_TEST_STRIPE_CONFIRM", "NAVOS_TEST_FAULT_INJECT",
  "NAVOS_TEST_LEDGER_RECON", "NAVOS_TEST_OAUTH_MOCK", "NAVOS_TEST_OAUTH_REAL",
  "NAVOS_TEST_CLOCK_HOOK", "NAVOS_TEST_WIN_AUTOMATION", "NAVOS_TEST_VISUAL_BASELINE",
  "NAVOS_TEST_PERF", "NAVOS_TEST_DECISION_FROZEN",
];
const externalValues = [
  "NAVOS_API_BASE_URL", "NAVOS_API_ALLOW_HOSTS", "NAVOS_API_TOKEN", "NAVOS_API_UID",
  "NAVOS_API_PRODUCT_ID", "NAVOS_API_SUBSCRIPTION_PLAN_ID", "NAVOS_API_CONTRACT_ID",
  "NAVOS_API_EXPECT_SIGNED", "NAVOS_API_EXPECT_CANCEL_TIME", "NAVOS_API_AUTHORIZATION",
  "NAVOS_API_GRAY_KEY", "NAVOS_API_ORIGIN", "NAVOS_API_REFERER", "NAVOS_API_APP_ID",
  "NAVOS_API_OPEN_ID", "NAVOS_API_DEVICE_ID", "NAVOS_API_PLATFORM", "NAVOS_API_LANG",
  "NAVOS_API_VERSION", "NAVOS_API_VIP_VERSION", "NAVOS_API_CHANNEL", "NAVOS_API_TRYNO",
  "NAVOS_API_OEMID", "NAVOS_STRIPE_SK", "NAVOS_STRIPE_PK", "NAVOS_WEB_BASE_URL",
  "NAVOS_WEB_STORAGE_STATE", "NAVOS_APP_EXECUTABLE", "NAVOS_INSTALLER_PATH",
  "NAVOS_L6_MODE", "NAVOS_L6_READ_ONLY", "NAVOS_L6_EXPECTED_PUBLISHER",
  "NAVOS_L6_EXPECTED_VERSION", "NAVOS_L6_EXPECTED_SHA256", "NAVOS_L6_EXPECTED_ARCH",
  "NAVOS_APP_USER_DATA_ARG", "NAVOS_APP_USER_DATA_TEMPLATE", "NAVOS_E2E_AUTH_MODE",
  "NAVOS_E2E_AUTH_ARG", "NAVOS_E2E_AUTH_TICKET", "NAVOS_E2E_UID", "NAVOS_E2E_TOKEN",
  "NAVOS_E2E_NICKNAME",
  "NAVOS_AGENT_GATEWAY_URL", "NAVOS_AGENT_GATEWAY_ALLOW_HOSTS", "NAVOS_AGENT_GATEWAY_TOKEN",
  "NAVOS_AGENT_ID", "NAVOS_AGENT_MODEL", "NAVOS_AGENT_TIMEOUT_MS", "NAVOS_AGENT_EVAL_REPEATS",
  "NAVOS_AGENT_EVAL_DATASET", "NAVOS_AGENT_JUDGE_ENABLED", "NAVOS_AGENT_JUDGE_URL",
  "NAVOS_AGENT_JUDGE_ALLOW_HOSTS", "NAVOS_AGENT_JUDGE_TOKEN", "NAVOS_AGENT_JUDGE_MODEL",
  "NAVOS_AGENT_JUDGE_MIN_SCORE",
];
if (layer === "L1") {
  for (const key of booleanFlags) env[key] = "0";
  for (const key of externalValues) delete env[key];
}
if (layer === "L3") {
  env.NAVOS_TEST_API_LIVE = "1";
  const agentEvalOnly = filters.length > 0
    && filters.every((file) => file.replaceAll("\\", "/").endsWith("specs/18-agent-eval.spec.ts"));
  if (agentEvalOnly) env.NAVOS_TEST_AGENT_EVAL = "1";
}
const defaultL3Files = [
  "specs/接口测试/14-credit-payment-api.spec.ts",
  "specs/接口测试/17-stripe-subscription-api.spec.ts",
];
const defaultL5Files = ["specs/主流程回归/20-desktop-e2e.spec.ts"];
const defaultL6Files = ["specs/发布验收/21-release-readonly.spec.ts"];
const defaultFiles = { L3: defaultL3Files, L5: defaultL5Files, L6: defaultL6Files };
const files = filters.length > 0 ? filters : (defaultFiles[layer] ?? []);
const vitest = resolve("node_modules/vitest/vitest.mjs");
// L5 会启动真实客户端，客户端存在单实例锁：多个 spec 文件并行会互相抢锁，
// 因此强制串行执行，避免出现与产品无关的偶发失败。
const extraArgs = layer === "L5" ? ["--no-file-parallelism"] : [];
const result = spawnSync(node, [vitest, "run", ...extraArgs, ...files], { stdio: "inherit", env });
process.exit(result.status ?? 1);