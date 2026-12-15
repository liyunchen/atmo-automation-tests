import { copyFileSync, existsSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const args = process.argv.slice(2);
const checkOnly = args.includes("--check");
const explicitConfig = args.find((arg) => !arg.startsWith("--"));
const configPath = resolve(explicitConfig || resolve(projectRoot, "config/agent-eval.config.json"));
const examplePath = resolve(projectRoot, "config/agent-eval.config.example.json");

if (!existsSync(configPath)) {
  if (explicitConfig) fail(`配置文件不存在：${configPath}`);
  copyFileSync(examplePath, configPath);
  console.log(`[Agent Eval] 已生成配置文件：${configPath}`);
  console.log("[Agent Eval] 可先编辑 Gateway、Prompt 和 Judge 配置；当前将按默认本机配置继续。\n");
}

let config;
try {
  config = JSON.parse(readFileSync(configPath, "utf8"));
} catch (error) {
  fail(`配置文件不是合法 JSON：${formatError(error)}`);
}

const gateway = requireObject(config.gateway, "gateway");
const evaluation = requireObject(config.evaluation, "evaluation");
const judge = requireObject(config.judge ?? {}, "judge");
const gatewayUrl = requireString(gateway.url, "gateway.url");
const gatewayHosts = requireStringList(gateway.allowHosts, "gateway.allowHosts");
const promptValue = requireString(evaluation.promptFile, "evaluation.promptFile");
const promptPath = isAbsolute(promptValue)
  ? promptValue
  : resolve(dirname(configPath), promptValue);
const repeats = requirePositiveInteger(evaluation.repeats ?? 1, "evaluation.repeats");
const timeoutMs = requirePositiveInteger(evaluation.timeoutMs ?? 300_000, "evaluation.timeoutMs");

if (!existsSync(promptPath)) fail(`Prompt 配置文件不存在：${promptPath}`);
validateUrl(gatewayUrl, gatewayHosts, "gateway", false);

const judgeEnabled = judge.enabled === true;
if (judgeEnabled) {
  const judgeUrl = requireString(judge.url, "judge.url");
  const judgeHosts = requireStringList(judge.allowHosts, "judge.allowHosts");
  requireString(judge.token, "judge.token");
  requireString(judge.model, "judge.model");
  validateUrl(judgeUrl, judgeHosts, "judge", true);
}

console.log(`[Agent Eval] 配置检查通过：${configPath}`);
console.log(`[Agent Eval] Prompt 文件：${promptPath}`);

validatePromptFile(promptPath);
const gatewayToken = optionalString(gateway.token, "gateway.token");
const gatewayAgentId = optionalString(gateway.agentId, "gateway.agentId") || "main";
const gatewayModel = optionalString(gateway.model, "gateway.model") || "openclaw";
const parsedGatewayUrl = new URL(gatewayUrl);
const gatewayIsLoopback = ["127.0.0.1", "localhost", "::1"].includes(parsedGatewayUrl.hostname);
if (!gatewayIsLoopback && !gatewayToken) fail("非本机 gateway 必须配置 gateway.token");

const judgeMinScore = requireScore(judge.minScore ?? 7, "judge.minScore");
const env = {
  ...process.env,
  NAVOS_AGENT_GATEWAY_URL: gatewayUrl,
  NAVOS_AGENT_GATEWAY_ALLOW_HOSTS: gatewayHosts.join(","),
  NAVOS_AGENT_GATEWAY_TOKEN: gatewayToken,
  NAVOS_AGENT_ID: gatewayAgentId,
  NAVOS_AGENT_MODEL: gatewayModel,
  NAVOS_AGENT_TIMEOUT_MS: String(timeoutMs),
  NAVOS_AGENT_EVAL_REPEATS: String(repeats),
  NAVOS_AGENT_EVAL_DATASET: promptPath,
  NAVOS_AGENT_JUDGE_ENABLED: judgeEnabled ? "1" : "0",
  NAVOS_AGENT_JUDGE_URL: optionalString(judge.url, "judge.url"),
  NAVOS_AGENT_JUDGE_ALLOW_HOSTS: requireStringList(judge.allowHosts ?? [], "judge.allowHosts", true).join(","),
  NAVOS_AGENT_JUDGE_TOKEN: optionalString(judge.token, "judge.token"),
  NAVOS_AGENT_JUDGE_MODEL: optionalString(judge.model, "judge.model"),
  NAVOS_AGENT_JUDGE_MIN_SCORE: String(judgeMinScore),
};
if (env.NODE_TLS_REJECT_UNAUTHORIZED === "0") {
  delete env.NODE_TLS_REJECT_UNAUTHORIZED;
  console.log("[Agent Eval] 已在子进程恢复默认 TLS 证书校验。");
}
if (checkOnly) {
  console.log("[Agent Eval] --check 完成，未请求 Gateway、未消耗模型额度。");
  process.exit(0);
}

const result = spawnSync(
  process.execPath,
  [resolve(projectRoot, "scripts/框架/run-layer.mjs"), "L3", "specs/接口测试/18-agent-eval.spec.ts"],
  { cwd: projectRoot, env, stdio: "inherit" },
);
if (result.error) fail(`启动评测失败：${formatError(result.error)}`);
process.exit(result.status ?? 1);

function requireObject(value, name) {
  if (!value || typeof value !== "object" || Array.isArray(value)) fail(`${name} 必须是 JSON 对象`);
  return value;
}

function requireString(value, name) {
  if (typeof value !== "string" || !value.trim()) fail(`${name} 必须是非空字符串`);
  return value.trim();
}

function optionalString(value, name) {
  if (value === undefined || value === null || value === "") return "";
  if (typeof value !== "string") fail(`${name} 必须是字符串`);
  return value.trim();
}

function requireStringList(value, name, allowEmpty = false) {
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string" || !item.trim())) {
    fail(`${name} 必须是字符串数组`);
  }
  const result = value.map((item) => item.trim());
  if (!allowEmpty && result.length === 0) fail(`${name} 不能为空`);
  return result;
}

function requirePositiveInteger(value, name) {
  if (!Number.isInteger(value) || value < 1) fail(`${name} 必须是大于 0 的整数`);
  return value;
}

function requireScore(value, name) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 10) {
    fail(`${name} 必须是 0 到 10 之间的数字`);
  }
  return value;
}

function validateUrl(raw, allowedHosts, name, allowPath) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    fail(`${name}.url 不是合法 URL`);
  }
  const loopback = ["127.0.0.1", "localhost", "::1"].includes(url.hostname);
  if (!allowedHosts.includes(url.hostname)) fail(`${name}.url 主机不在 ${name}.allowHosts 白名单`);
  if (/prod|production/i.test(url.hostname)) fail(`${name}.url 禁止指向生产域名`);
  if (!loopback && url.protocol !== "https:") fail(`${name}.url 非本机地址必须使用 HTTPS`);
  if (!allowPath && !["", "/"].includes(url.pathname)) fail(`${name}.url 应填写根地址，不含接口路径`);
}

function validatePromptFile(path) {
  let prompts;
  try {
    prompts = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    fail(`Prompt 配置文件不是合法 JSON：${formatError(error)}`);
  }
  if (!Array.isArray(prompts) || prompts.length === 0) fail("Prompt 配置必须是非空 JSON 数组");
  const ids = new Set();
  prompts.forEach((item, index) => {
    if (!item || typeof item !== "object" || typeof item.id !== "string" || typeof item.prompt !== "string") {
      fail(`Prompt 配置第 ${index + 1} 项必须包含字符串 id 和 prompt`);
    }
    if (!item.id.trim() || !item.prompt.trim()) fail(`Prompt 配置第 ${index + 1} 项的 id/prompt 不能为空`);
    if (ids.has(item.id)) fail(`Prompt 配置 id 重复：${item.id}`);
    ids.add(item.id);
  });
}

function formatError(error) {
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}

function fail(message) {
  console.error(`[Agent Eval] ${message}`);
  process.exit(2);
}
