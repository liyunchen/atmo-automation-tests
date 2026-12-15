// 全自动收尾：免费测试 → 扣费提交 → 汇总。可重复运行（RESUME=1 跳过已完成的提交）。
import { spawnSync, spawn } from "node:child_process";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { ROOT, RES } from "./paths.mjs";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (m) => console.log(`[${new Date().toISOString().slice(11, 19)}] ${m}`);
const sh = (args, opt = {}) => spawnSync("node", args, { cwd: ROOT, encoding: "utf8", env: process.env, timeout: opt.timeout || 3 * 3600e3, stdio: ["ignore", "pipe", "pipe"] });
async function ensureApp() {
  for (let i = 0; i < 3; i++) {
    for (let k = 0; k < 4; k++) { try { const r = await fetch("http://127.0.0.1:9222/json/version", { signal: AbortSignal.timeout(8000) }); if (r.ok) return true; } catch {} await sleep(8000); }
    log("重启 navos"); spawnSync("pkill", ["-f", "navos.app/Contents/MacOS"]); await sleep(6000); spawn("/Applications/navos.app/Contents/MacOS/navos", ["--remote-debugging-port=9222", "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding", "--disable-background-timer-throttling"], { detached: true, stdio: "ignore" }).unref(); await sleep(45000);
  }
  return false;
}
const plan = JSON.parse(fs.readFileSync(RES + "paid-plan.json", "utf8"));
const ids = (pred) => plan.filter(pred).map((x) => x.id);
const phase = async (name, fn) => { log(`开始：${name}`); try { await fn(); } catch (e) { log(`异常：${name} ${e}`); } log(`结束：${name}`); };

await phase("刷新目录", async () => { await ensureApp(); sh(["scripts/多模态需求测试/gohome.mjs"], { timeout: 120e3 }); const r = sh(["scripts/多模态需求测试/live_catalog.mjs"], { timeout: 300e3 }); log((r.stdout || "").trim().split("\n").slice(-2).join(" | ")); });
const hasKl = (() => { try { return !!JSON.parse(fs.readFileSync(RES + "mcd-estimates.json", "utf8")).video["Kling 4.0"]?.grid; } catch { return false; } })();
if (!hasKl) await phase("Kling 估价采集（免费）", async () => { await ensureApp(); sh(["scripts/多模态需求测试/gohome.mjs"], { timeout: 120e3 }); const r = sh(["scripts/多模态需求测试/run_estimates.mjs", "Kling 4.0"]); log((r.stdout || "").trim().split("\n").slice(-3).join(" | ").slice(0, 400)); });
await phase("Kling 界面参数与素材（免费）", async () => { await ensureApp(); sh(["scripts/多模态需求测试/gohome.mjs"], { timeout: 120e3 }); const r = sh(["scripts/多模态需求测试/run_models_ui.mjs", "KL"]); log((r.stdout || "").trim().split("\n").slice(-2).join(" | ")); });
await phase("图片模型界面参数与素材（免费）", async () => { await ensureApp(); sh(["scripts/多模态需求测试/gohome.mjs"], { timeout: 120e3 }); const r = sh(["scripts/多模态需求测试/run_images_ui.mjs"]); log((r.stdout || "").trim().split("\n").slice(-2).join(" | ")); });
const batches = [
  ["Kling 4.0 真实提交", ids((x) => x.id.startsWith("K-") || x.id.startsWith("X-KL"))],
  ["图片模型真实提交", ids((x) => x.id.startsWith("I2-") || x.id.startsWith("X-IMG"))],
  ["Wan adaptive 补充", ids((x) => x.id.startsWith("X-WAN"))],
  ["MiniMax H3 真实提交", ids((x) => x.id.startsWith("V-MMH3-"))],
  ["Seedance 2.0 真实提交", ids((x) => x.id.startsWith("V-SD20-"))],
  ["Seedance 2.5 真实提交", ids((x) => x.id.startsWith("V-SD25-"))],
];
for (const [name, list] of batches) {
  await phase(name, async () => { await ensureApp(); const r = spawnSync("node", ["scripts/多模态需求测试/paid_batch.mjs", ...list], { cwd: ROOT, encoding: "utf8", env: { ...process.env, RESUME: "1" }, timeout: 4 * 3600e3, maxBuffer: 64e6 }); fs.writeFileSync(`/tmp/paid_${name.replace(/\s+/g, "_")}.log`, (r.stdout || "") + (r.stderr || "")); log((r.stdout || "").trim().split("\n").slice(-2).join(" | ")); });
}
log("全部阶段结束");
