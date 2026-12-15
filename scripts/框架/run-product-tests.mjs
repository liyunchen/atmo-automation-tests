import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { collectMindDevTests, collectServerDevTests } from "./lib/dev-tests.mjs";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const workspace = fileURLToPath(new URL("../../../../", import.meta.url));
// Windows 走 PowerShell runner（.ps1），macOS/Linux 走 bash runner（.sh）；两套语义一致，退出码 0/1/2 = PASS/FAIL/BLOCKED。
const isWin = process.platform === "win32";
const runnerExt = isWin ? "ps1" : "sh";
const projects = {
  server: {
    commitEnv: "NAVOS_MIND_SERVER_COMMIT",
    repo: resolve(process.env.NAVOS_MIND_SERVER_REPO?.trim() || resolve(workspace, "代码/navos-mind-server")),
    runner: resolve(workspace, `脚本/run_real_repo_pytest.${runnerExt}`),
  },
  mind: {
    commitEnv: "NAVOS_MIND_COMMIT",
    repo: resolve(process.env.NAVOS_MIND_REPO?.trim() || resolve(workspace, "代码/navos-mind")),
    runner: resolve(workspace, `脚本/run_real_repo_test.${runnerExt}`),
  },
};
const suites = {
  ledger: { project: "server", files: ["backend/tests/test_proxy_async_task_ledger.py"] },
  "usage-metering": { project: "server", files: ["backend/tests/test_proxy_usage_metering.py"] },
  "raw-traffic": { project: "server", files: ["backend/tests/test_proxy_raw_traffic_requirement.py"] },
  "http-logging": { project: "server", files: ["backend/tests/test_http_logging.py"] },
  "points-expired": { project: "server", files: ["backend/tests/test_points_expired_builder.py", "backend/tests/test_points_expired_protocol_formats.py", "backend/tests/test_points_expired_middleware_integration.py"] },
  "mind-cron": { project: "mind", config: "test/vitest/vitest.cron.config.ts", files: ["src/cron/active-jobs-manual-run.test.ts"] },
  "mind-agent-abort": { project: "mind", config: "test/vitest/vitest.unit-fast.config.ts", files: ["src/agents/pi-embedded-runner/run/abortable.test.ts"] },
  "mind-gateway-recovery": { project: "mind", config: "test/vitest/vitest.gateway-server.config.ts", files: ["src/gateway/server-startup-config.recovery.test.ts"] },
  "mind-log-redaction": { project: "mind", config: "test/vitest/vitest.logging.config.ts", files: ["src/logging/redact.test.ts"] },
  "mind-oom": { project: "mind", config: "test/vitest/vitest.unit-fast.config.ts", files: ["src/process/linux-oom-score.test.ts"] },
};

// ---- dev 套件：开发随需求/修复提交的仓内测试（起点日期之后新增/修改），数据来自 git 历史，见 scripts/lib/dev-tests.mjs ----
// 默认的 `test:unit-product` 只跑上面固定的 10 个套件（稳定基线）；dev-* 需显式点名或用 `test:unit-product:dev`。
const devSuiteNames = ["dev-mind-web", "dev-mind-navos", "dev-mind-core", "dev-server-py", "dev-server-go"];
const isDev = (name) => devSuiteNames.includes(name);

const requested = process.argv.slice(2);
const expanded = requested.flatMap((name) => (name === "dev" ? devSuiteNames : [name]));
const selected = expanded.length ? expanded : Object.keys(suites);

if (selected.some(isDev)) {
  if (isWin) {
    console.error("[L2] BLOCKED: dev-* 套件目前只有 bash runner（macOS/Linux）；Windows 的 .ps1 runner 尚未支持批量与 test-projects 模式。");
    process.exit(2);
  }
  const needMind = selected.some((name) => name.startsWith("dev-mind-"));
  const needServer = selected.includes("dev-server-py") || selected.includes("dev-server-go");
  const since = process.env.NAVOS_DEV_TESTS_SINCE;
  const mindDev = needMind ? collectMindDevTests({ repo: projects.mind.repo, ...(since ? { since } : {}) }) : undefined;
  const serverDev = needServer ? collectServerDevTests({ repo: projects.server.repo, ...(since ? { since } : {}) }) : undefined;
  if (mindDev) {
    suites["dev-mind-web"] = { project: "mind", mode: "apps", subapp: "apps/web", files: mindDev.web };
    suites["dev-mind-navos"] = { project: "mind", mode: "apps", subapp: "apps/navos", files: mindDev.navos };
    suites["dev-mind-core"] = { project: "mind", mode: "projects", files: mindDev.core };
  }
  if (serverDev) {
    suites["dev-server-py"] = { project: "server", files: serverDev.py };
    suites["dev-server-go"] = { project: "server", files: serverDev.go, runner: resolve(workspace, "脚本/run_real_repo_go.sh") };
  }
  for (const name of devSuiteNames) if (suites[name] && suites[name].files.length === 0) delete suites[name];
}
const unknown = selected.filter((name) => !suites[name]);
if (unknown.length) {
  console.error(`[L2] BLOCKED: 未知套件 ${unknown.join(", ")}；可选：${Object.keys(suites).join(", ")}`);
  process.exit(2);
}

const selectedProjects = [...new Set(selected.map((name) => suites[name].project))];
const commits = {};
for (const projectName of selectedProjects) {
  const project = projects[projectName];
  if (!existsSync(project.runner) || !existsSync(resolve(project.repo, ".git"))) {
    console.error(`[L2] BLOCKED: ${projectName} 产品仓或非破坏性 runner 不存在。`);
    process.exit(2);
  }
  commits[projectName] = process.env[project.commitEnv]?.trim() || spawnSync("git", ["-C", project.repo, "rev-parse", "HEAD"], { encoding: "utf8" }).stdout?.trim();
  if (!commits[projectName]) {
    console.error(`[L2] BLOCKED: 无法解析 ${projectName} 目标 commit。`);
    process.exit(2);
  }
}

const results = [];
for (const name of selected) {
  const suite = suites[name];
  const project = projects[suite.project];
  const commit = commits[suite.project];
  let command;
  let args;
  if (isWin) {
    command = "powershell.exe";
    args = ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", project.runner, "-Commit", commit, "-RepoPath", project.repo];
    if (suite.project === "server") {
      args.push("-TestFiles", suite.files.join(","));
      if (process.env.NAVOS_SERVER_TEST_VENV?.trim()) args.push("-VenvPath", resolve(process.env.NAVOS_SERVER_TEST_VENV));
    } else {
      args.push("-Config", suite.config, "-TestFiles", suite.files[0], "-InstallNativeBindingOverlay");
    }
  } else {
    command = "bash";
    args = [project.runner, "--commit", commit, "--repo", project.repo];
    if (name === "dev-server-go") {
      args[0] = suite.runner;
      args.push("--files", suite.files.join(","));
    } else if (isDev(name) && suite.project === "mind") {
      // apps/* 子工程用 apps 模式；根工程测试用产品自带路由器。runner 统一为 run_navos_mind_vitest.sh
      args[0] = resolve(workspace, "脚本/run_navos_mind_vitest.sh");
      args.push("--mode", suite.mode, "--files", suite.files.join(";"));
      if (suite.subapp) args.push("--subapp", suite.subapp);
      if (process.env.NAVOS_MIND_INSTALL_DEPS === "1") args.push("--install");
    } else if (suite.project === "server") {
      args.push("--files", suite.files.join(","));
      if (process.env.NAVOS_SERVER_TEST_VENV?.trim()) args.push("--venv", resolve(process.env.NAVOS_SERVER_TEST_VENV));
    } else {
      // 依赖策略由 runner 自动判定：主仓 node_modules 不完整时在临时 worktree 内 pnpm install；NAVOS_MIND_INSTALL_DEPS=1 可强制。
      args.push("--config", suite.config, "--files", suite.files[0]);
      if (process.env.NAVOS_MIND_INSTALL_DEPS === "1") args.push("--install");
    }
  }
  console.log(`\n[L2] START suite=${name} project=${suite.project} commit=${commit} files=${suite.files.length}${suite.config ? ` config=${suite.config}` : ""}`);
  const env = { ...process.env, NAVOS_TEST_LAYER: "L2" };
  delete env.OPENCLAW_VITEST_INCLUDE_FILE;
  if (name === "points-expired") {
    const ignoredCopyAssertions = [
      "tests/test_points_expired_builder.py::TestBuildResponse::test_build_response_table_driven",
      "tests/test_points_expired_builder.py::TestBuildResponse::test_build_response_message_locale_table_driven",
      "tests/test_points_expired_middleware_integration.py::TestPointsExpiredChatEndpoints::test_chat_non_stream_returns_200_mock[openai_non_stream]",
      "tests/test_points_expired_middleware_integration.py::TestPointsExpiredChatEndpoints::test_chat_non_stream_returns_200_mock[anthropic_non_stream]",
      "tests/test_points_expired_middleware_integration.py::TestPointsExpiredChatEndpoints::test_chat_non_stream_returns_200_mock[responses_non_stream]",
    ].map((nodeId) => `--deselect=${nodeId}`);
    env.PYTEST_ADDOPTS = [env.PYTEST_ADDOPTS?.trim(), ...ignoredCopyAssertions]
      .filter(Boolean)
      .join(" ");
    console.log("[L2] points-expired: 按产品口径忽略5条文案断言，协议/状态/流式测试仍正常执行。");
  }
  let counts = "";
  let result;
  if (isDev(name)) {
    // dev 套件文件多、输出长：完整日志落到 .dev-tests/logs/（已 gitignore），控制台只回放并汇总计数
    result = spawnSync(command, args, { encoding: "utf8", env, maxBuffer: 512 * 1024 * 1024 });
    const output = `${result.stdout ?? ""}${result.stderr ?? ""}`;
    process.stdout.write(output);
    mkdirSync(".dev-tests/logs", { recursive: true });
    writeFileSync(`.dev-tests/logs/${name}.log`, output);
    // vitest 可能分多个 shard（test-projects），把每个 "Tests  x failed | y passed (n)" 汇总
    const total = { failed: 0, passed: 0, skipped: 0, todo: 0 };
    let seenVitest = false;
    for (const line of output.replace(/\x1B\[[0-9;]*m/g, "").split("\n")) {
      if (!/^\s*Tests\s+/.test(line)) continue;
      seenVitest = true;
      for (const [, n, kind] of line.matchAll(/(\d+) (failed|passed|skipped|todo)/g)) total[kind] += Number(n);
    }
    const goSummary = /\[real-go\] SUMMARY pkg_ok=(\d+) pkg_fail=(\d+) pkg_nofile=(\d+) test_fail=(\d+)/.exec(output);
    const pytest = /=+ (.*?) in [\d.]+s/.exec(output);
    counts = goSummary
      ? `packages: ${goSummary[1]} ok | ${goSummary[2]} fail | ${goSummary[3]} no-test-files; failed tests: ${goSummary[4]}`
      : seenVitest
        ? `tests: ${total.failed} failed | ${total.passed} passed | ${total.skipped} skipped | ${total.todo} todo`
        : pytest ? `tests: ${pytest[1]}` : "";
  } else {
    result = spawnSync(command, args, { stdio: "inherit", env });
  }
  const status = result.status ?? 2;
  if (result.error) console.error(`[L2] BLOCKED: ${result.error.message}`);
  results.push({ name, status, files: suite.files.length, counts });
}

console.log("\n[L2] SUMMARY");
for (const result of results) console.log(`- ${result.name}: ${result.status === 0 ? "PASS" : result.status === 2 ? "BLOCKED" : "FAIL"} (exit ${result.status})${result.counts ? ` [${result.files} files; ${result.counts}]` : ""}`);
const finalStatus = results.some((result) => result.status === 2) ? 2 : results.some((result) => result.status !== 0) ? 1 : 0;
process.exit(finalStatus);