import { spawnSync } from "node:child_process";
import { existsSync, lstatSync } from "node:fs";
import { homedir } from "node:os";
import { basename, extname, join, resolve } from "node:path";

const layer = String(process.argv[2] ?? "L1").toUpperCase();
const filters = process.argv.slice(3);
const subscriptionReadOnly = layer === "L3"
  && filters.length > 0
  && filters.every((file) => file.replaceAll("\\", "/").endsWith("specs/17-stripe-subscription-api.spec.ts"));
const errors = [];
const required = (name) => { if (!process.env[name]?.trim()) errors.push(`${name} 未配置`); };
const exists = (name) => { const value = process.env[name]?.trim(); if (!value || !existsSync(resolve(value))) errors.push(`${name} 路径不存在`); };
const truthy = (name) => ["1", "true"].includes((process.env[name] ?? "").toLowerCase());
if (!/^L[1-6]$/.test(layer)) errors.push(`未知层级 ${layer}`);
if (Number(process.versions.node.split(".")[0]) < 18) errors.push("Node.js 需要 18 或更高版本");
if (!existsSync(resolve("node_modules/vitest/vitest.mjs"))) errors.push("依赖未安装，请先执行 npm ci");
if (layer === "L2") {
  const workspace = resolve("../..");
  const serverRepo = resolve(process.env.NAVOS_MIND_SERVER_REPO?.trim() || resolve(workspace, "代码/navos-mind-server"));
  const mindRepo = resolve(process.env.NAVOS_MIND_REPO?.trim() || resolve(workspace, "代码/navos-mind"));
  const runnerExt = process.platform === "win32" ? "ps1" : "sh";
  const serverRunner = resolve(workspace, `脚本/run_real_repo_pytest.${runnerExt}`);
  const mindRunner = resolve(workspace, `脚本/run_real_repo_test.${runnerExt}`);
  const venvPython = process.platform === "win32" ? "Scripts/python.exe" : "bin/python";
  const venv = resolve(process.env.NAVOS_SERVER_TEST_VENV?.trim() || join(homedir(), "navos-srv-venv"));
  const nodeParts = process.versions.node.split(".").map(Number);
  const nodeIsSupported = nodeParts[0] > 22 || (nodeParts[0] === 22 && (nodeParts[1] > 19 || (nodeParts[1] === 19 && nodeParts[2] >= 0)));
  if (!existsSync(resolve(serverRepo, ".git"))) errors.push("NAVOS_MIND_SERVER_REPO 不存在或不是 Git 仓库");
  if (!existsSync(resolve(mindRepo, ".git"))) errors.push("NAVOS_MIND_REPO 不存在或不是 Git 仓库");
  if (!existsSync(serverRunner)) errors.push(`缺少 脚本/run_real_repo_pytest.${runnerExt}`);
  if (!existsSync(mindRunner)) errors.push(`缺少 脚本/run_real_repo_test.${runnerExt}`);
  if (!existsSync(resolve(venv, venvPython))) {
    errors.push(process.platform === "win32"
      ? "L2 后端真测 venv 不存在，请配置 NAVOS_SERVER_TEST_VENV"
      : "L2 后端真测 venv 不存在（需 Python>=3.11）：执行 脚本/setup_mac_env.sh --install，或配置 NAVOS_SERVER_TEST_VENV");
  }
  if (process.platform !== "win32") {
    const hasPnpm = spawnSync("pnpm", ["-v"], { encoding: "utf8" }).status === 0
      || spawnSync("corepack", ["pnpm", "-v"], { encoding: "utf8" }).status === 0;
    if (!hasPnpm) errors.push("L2 前端真测需要 pnpm（或 corepack）：执行 脚本/setup_mac_env.sh --install");
  }
  if (!nodeIsSupported) errors.push("L2 前端真测需要 Node.js >=22.19.0");
}
const agentEvalOnly = layer === "L3"
  && filters.length > 0
  && filters.every((file) => file.replaceAll("\\", "/").endsWith("specs/18-agent-eval.spec.ts"));
if (agentEvalOnly) {
  required("NAVOS_AGENT_GATEWAY_URL");
  required("NAVOS_AGENT_GATEWAY_ALLOW_HOSTS");
  const validateAllowedUrl = (urlName, allowName, label, allowPath = false) => {
    const rawUrl = process.env[urlName]?.trim() ?? "";
    const rawAllow = process.env[allowName]?.trim() ?? "";
    if (!rawUrl || !rawAllow) return;
    try {
      const url = new URL(rawUrl);
      const allow = rawAllow.split(",").map((x) => x.trim()).filter(Boolean);
      const loopback = ["127.0.0.1", "localhost", "::1"].includes(url.hostname);
      if (!allow.includes(url.hostname)) errors.push(`${urlName} 主机不在 ${allowName} 白名单`);
      if (/prod|production/i.test(url.hostname)) errors.push(`${label} 禁止指向生产域名`);
      if (url.protocol !== "https:" && !loopback) errors.push(`${label} 非本机地址必须使用 HTTPS`);
      if (!allowPath && !["", "/"].includes(url.pathname)) errors.push(`${urlName} 应填写 Gateway 根地址，不含接口路径`);
    } catch { errors.push(`${urlName} 不是合法 URL`); }
  };
  validateAllowedUrl("NAVOS_AGENT_GATEWAY_URL", "NAVOS_AGENT_GATEWAY_ALLOW_HOSTS", "Agent Gateway");
  try {
    const gateway = new URL(process.env.NAVOS_AGENT_GATEWAY_URL ?? "");
    const loopback = ["127.0.0.1", "localhost", "::1"].includes(gateway.hostname);
    if (!loopback && !process.env.NAVOS_AGENT_GATEWAY_TOKEN?.trim()) {
      errors.push("非本机 Agent Gateway 必须配置 NAVOS_AGENT_GATEWAY_TOKEN");
    }
  } catch { /* URL 错误已在上方记录 */ }
  const dataset = process.env.NAVOS_AGENT_EVAL_DATASET?.trim();
  if (dataset && !existsSync(resolve(dataset))) errors.push("NAVOS_AGENT_EVAL_DATASET 路径不存在");
  if (truthy("NAVOS_AGENT_JUDGE_ENABLED")) {
    required("NAVOS_AGENT_JUDGE_URL");
    required("NAVOS_AGENT_JUDGE_ALLOW_HOSTS");
    required("NAVOS_AGENT_JUDGE_TOKEN");
    required("NAVOS_AGENT_JUDGE_MODEL");
    validateAllowedUrl("NAVOS_AGENT_JUDGE_URL", "NAVOS_AGENT_JUDGE_ALLOW_HOSTS", "Agent Judge", true);
  }
  if (process.env.NODE_TLS_REJECT_UNAUTHORIZED === "0") {
    errors.push("Agent eval 禁止 NODE_TLS_REJECT_UNAUTHORIZED=0，必须启用 HTTPS 证书校验");
  }
  if (errors.length) {
    console.error(`[preflight:${layer}] BLOCKED\n` + errors.map((x) => `- ${x}`).join("\n"));
    process.exit(2);
  }
  console.log(`[preflight:${layer}] PASS（Agent eval；仅显示配置状态，不输出任何凭证值）`);
  process.exit(0);
}
if (layer === "L3") {
  required("NAVOS_API_BASE_URL");
  required("NAVOS_API_ALLOW_HOSTS");
  if (process.env.NODE_TLS_REJECT_UNAUTHORIZED === "0") {
    errors.push("L3 禁止 NODE_TLS_REJECT_UNAUTHORIZED=0，必须启用 HTTPS 证书校验");
  }
  if (!subscriptionReadOnly) required("NAVOS_API_PRODUCT_ID");
  if (!process.env.NAVOS_API_TOKEN?.trim() && !process.env.NAVOS_API_UID?.trim()) errors.push("NAVOS_API_TOKEN/NAVOS_API_UID 至少配置一个");
  const contractId = process.env.NAVOS_API_CONTRACT_ID?.trim() ?? "";
  if (contractId && !process.env.NAVOS_API_UID?.trim()) errors.push("显式合约查询必须配置 NAVOS_API_UID，以判定 Owner/Foreign-user 场景");
  if (contractId && !/^ct\d{26}$/.test(contractId)) errors.push("NAVOS_API_CONTRACT_ID 格式不符合 ct + 26 位数字");
  if ((truthy("NAVOS_API_EXPECT_SIGNED") || truthy("NAVOS_API_EXPECT_CANCEL_TIME")) && !contractId) {
    errors.push("合约状态强断言必须同时配置 NAVOS_API_CONTRACT_ID");
  }
  try {
    const url = new URL(process.env.NAVOS_API_BASE_URL ?? "");
    const allow = (process.env.NAVOS_API_ALLOW_HOSTS ?? "").split(",").map((x) => x.trim()).filter(Boolean);
    if (!allow.includes(url.hostname)) errors.push("NAVOS_API_BASE_URL 主机不在 NAVOS_API_ALLOW_HOSTS 白名单");
    if (/prod|production/i.test(url.hostname)) errors.push("禁止对生产域名执行自动化");
  } catch { errors.push("NAVOS_API_BASE_URL 不是合法 URL"); }
  if (truthy("NAVOS_TEST_STRIPE_CONFIRM")) {
    const sk = process.env.NAVOS_STRIPE_SK?.trim() ?? "";
    const pk = process.env.NAVOS_STRIPE_PK?.trim() ?? "";
    if (!sk && !pk) errors.push("Stripe 确认需要 NAVOS_STRIPE_SK 或 NAVOS_STRIPE_PK");
    if (sk && !sk.startsWith("sk_test_")) errors.push("只允许 Stripe test mode secret key");
    if (pk && !pk.startsWith("pk_test_")) errors.push("只允许 Stripe test mode publishable key");
    if (!sk && pk) {
      try { const { chromium } = await import("playwright"); if (!existsSync(chromium.executablePath())) errors.push("使用 NAVOS_STRIPE_PK 时必须先安装 Chromium"); }
      catch { errors.push("无法检查 Playwright Chromium"); }
    }
  }
}
if (layer === "L4") required("NAVOS_WEB_BASE_URL");
if (layer === "L5") {
  // L5 有两条互斥路径：桌面 EXE（Electron + CDP）与 Web（浏览器 storageState）。
  // 桌面路径的登录态由 AuthProvider 提供，不使用浏览器 storageState，因此两者分开校验。
  const webTarget = (process.env.NAVOS_L5_TARGET ?? "").trim().toLowerCase() === "web";
  const desktop = webTarget ? "" : process.env.NAVOS_APP_EXECUTABLE?.trim();
  const web = process.env.NAVOS_WEB_BASE_URL?.trim();
  if (!desktop && !web) errors.push("L5 需要 NAVOS_APP_EXECUTABLE 或 NAVOS_WEB_BASE_URL");
  required("NAVOS_FIXED_MODEL");
  if (desktop) {
    exists("NAVOS_APP_EXECUTABLE");
    const mode = (process.env.NAVOS_E2E_AUTH_MODE?.trim() || "reuse-profile").toLowerCase();
    if (mode === "interactive-desktop") {
      if (process.platform !== 'win32' || !process.env.NAVOS_WINDOWS_REPORT) errors.push('请从 Windows 桌面测试入口启动');
      exists('NAVOS_WINDOWS_REPORT');
      if (process.env.NAVOS_E2E_REAL_PROFILE !== '1' || process.env.NAVOS_WINDOWS_TEST_DIR || process.env.NAVOS_APP_USER_DATA_TEMPLATE)
        errors.push('统一登录必须与浏览器使用同一个 Navos 默认目录，请从新版 Windows 入口启动');
    }
    const modes = ["interactive-desktop", "reuse-profile", "manual-inject", "e2e-ticket"];
    if (!modes.includes(mode)) errors.push(`NAVOS_E2E_AUTH_MODE 非法，可选：${modes.join(" / ")}`);
    // macOS 真实 profile 直接由客户端加载，只有隔离启动才会复制模板。
    const realMacProfile = process.platform === "darwin" && process.env.NAVOS_E2E_REAL_PROFILE === "1";
    if (mode === "reuse-profile" && !realMacProfile) exists("NAVOS_APP_USER_DATA_TEMPLATE");
    if (mode === "manual-inject") {
      required("NAVOS_E2E_UID");
      required("NAVOS_E2E_TOKEN");
      if (["1", "true"].includes((process.env.CI ?? "").toLowerCase())) errors.push("manual-inject 禁止在 CI 中使用，请改用 e2e-ticket");
    }
    if (mode === "e2e-ticket") required("NAVOS_E2E_AUTH_TICKET");
    console.log(`[preflight:${layer}] 桌面路径登录方式：${mode}`);
  }
  // Web 目标用持久化 profile（scripts/主流程回归/web_login.mjs 生成）代替 storageState
  if (web) exists(webTarget ? "NAVOS_WEB_PROFILE_DIR" : "NAVOS_WEB_STORAGE_STATE");
}
if (layer === "L6") {
  // Windows：installed-tree=.exe 主程序，installer=NSIS .exe；macOS：installed-tree=.app 目录，installer=.dmg/.pkg 文件。
  const isWin = process.platform === "win32";
  const isMac = process.platform === "darwin";
  if (!isWin && !isMac) errors.push("当前 L6 只支持 Windows / macOS 发布物");
  const mode = (process.env.NAVOS_L6_MODE?.trim() || "").toLowerCase();
  if (!['installed-tree', 'installer'].includes(mode)) {
    errors.push("NAVOS_L6_MODE 必须为 installed-tree 或 installer");
  }
  if (process.env.NAVOS_L6_READ_ONLY?.trim() !== "1") {
    errors.push("当前 L6 仅支持只读检查，必须显式设置 NAVOS_L6_READ_ONLY=1");
  }
  const targetName = mode === "installed-tree" ? "NAVOS_APP_EXECUTABLE" : "NAVOS_INSTALLER_PATH";
  if ((isWin || isMac) && (mode === "installed-tree" || mode === "installer")) {
    exists(targetName);
    const raw = process.env[targetName]?.trim();
    if (raw && existsSync(resolve(raw))) {
      const path = resolve(raw);
      const stat = lstatSync(path);
      const extension = extname(path).toLowerCase();
      if (stat.isSymbolicLink()) errors.push(`${targetName} 不允许指向符号链接`);
      if (isWin) {
        if (!stat.isFile()) errors.push(`${targetName} 必须指向普通文件，不能是目录`);
        if (mode === "installed-tree" && extension !== ".exe") {
          errors.push("installed-tree 模式要求 NAVOS_APP_EXECUTABLE 指向 .exe");
        }
        if (mode === "installer") {
          if (extension !== ".exe") errors.push("installer 模式当前仅接受 NSIS .exe 安装包");
          const name = basename(path).toLowerCase();
          if (name === "navos.exe" || name.startsWith("uninstall")) {
            errors.push("NAVOS_INSTALLER_PATH 不能是产品主程序或卸载器，必须指向真正安装包");
          }
        }
      } else {
        if (mode === "installed-tree") {
          if (!stat.isDirectory() || extension !== ".app") errors.push("macOS installed-tree 模式要求 NAVOS_APP_EXECUTABLE 指向 .app 目录（如 /Applications/navos.app）");
          else if (!existsSync(join(path, "Contents", "Info.plist"))) errors.push("NAVOS_APP_EXECUTABLE 不是有效 .app：缺少 Contents/Info.plist");
        } else {
          if (!stat.isFile()) errors.push(`${targetName} 必须指向普通文件`);
          if (![".dmg", ".pkg"].includes(extension)) errors.push("macOS installer 模式当前仅接受 .dmg / .pkg");
        }
      }
    }
  }
  const expectedHash = process.env.NAVOS_L6_EXPECTED_SHA256?.trim() ?? "";
  if (expectedHash && !/^[a-f0-9]{64}$/i.test(expectedHash)) {
    errors.push("NAVOS_L6_EXPECTED_SHA256 必须为 64 位十六进制 SHA-256");
  }
  const expectedArch = process.env.NAVOS_L6_EXPECTED_ARCH?.trim().toLowerCase() ?? "";
  if (expectedArch && !["x64", "x86", "arm64", "universal"].includes(expectedArch)) {
    errors.push("NAVOS_L6_EXPECTED_ARCH 仅支持 x64 / x86 / arm64 / universal");
  }
}
if (errors.length) { console.error(`[preflight:${layer}] BLOCKED\n` + errors.map((x) => `- ${x}`).join("\n")); process.exit(2); }
console.log(`[preflight:${layer}] PASS（仅显示配置状态，不输出任何凭证值）`);
