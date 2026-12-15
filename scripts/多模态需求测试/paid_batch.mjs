// 按编号连续执行 prepare→校验→submit；遇到异常记录后继续（连续 3 次失败才停）。支持 RESUME=1 跳过已完成编号。
import { spawnSync, spawn } from "node:child_process";
import fs from "node:fs";
import { ROOT, RES } from "./paths.mjs";
const ids = process.argv.slice(2);
const plan = JSON.parse(fs.readFileSync(RES + "paid-plan.json", "utf8"));
let spent = 0, fails = 0;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const run = (args) => spawnSync("node", ["scripts/多模态需求测试/paid.mjs", ...args], { cwd: ROOT, encoding: "utf8", env: process.env, timeout: 30 * 60e3 });
async function ensureApp() {
  for (let i = 0; i < 3; i++) {
    for (let k = 0; k < 4; k++) { try { const r = await fetch("http://127.0.0.1:9222/json/version", { signal: AbortSignal.timeout(8000) }); if (r.ok) return true; } catch {} await sleep(8000); }
    console.log("客户端调试端口不可用，尝试重启 navos");
    spawnSync("pkill", ["-f", "navos.app/Contents/MacOS"]); await sleep(6000);
    spawn("/Applications/navos.app/Contents/MacOS/navos", ["--remote-debugging-port=9222", "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding", "--disable-background-timer-throttling"], { detached: true, stdio: "ignore" }).unref();
    await sleep(45000);
  }
  return false;
}
const done = (id) => { try { const e = JSON.parse(fs.readFileSync(`${RES}paid-results/${id}.json`, "utf8")); return e && e.账本 && ["succeeded", "failed"].includes(e.任务?.status); } catch { return false; } };
for (const id of ids) {
  const item = plan.find((x) => x.id === id);
  if (!item) { console.log("计划里没有", id); continue; }
  if (process.env.RESUME && done(id)) { console.log(`跳过已完成 ${id}`); continue; }
  console.log(`\n=== ${id} ${item.model} ===`);
  if (!(await ensureApp())) { console.log("客户端无法启动，停止"); process.exit(1); }
  let p = run(["prepare", id]);
  for (let k = 0; k < 2 && p.status !== 0; k++) { console.log(`prepare 第 ${k + 1} 次失败，重试`); await sleep(3000); p = run(["prepare", id]); }
  const out = p.stdout || "";
  let info = {}; try { info = JSON.parse(out.slice(out.indexOf("{"))); } catch {}
  console.log("prepare:", JSON.stringify({ 界面预计: info["界面预计积分"], 计划: info["计划预计"], 余额: info["余额_接口"], 按钮: info["发送按钮"] }));
  if (p.status !== 0 || (info["界面预计积分"] == null && item.kind !== "image")) { console.log("prepare 失败，跳过此项\n", (p.stderr || out).slice(-300)); fs.writeFileSync(`${RES}paid-results/${id}.blocked.json`, JSON.stringify({ id, 原因: "prepare 失败", 输出: (p.stderr || out).slice(-800) })); if (++fails >= 3) { console.log("连续 3 项失败，停止"); process.exit(1); } continue; }
  const est = info["界面预计积分"] ?? item.price;
  if (info["余额_接口"] != null && info["余额_接口"] < Math.max(est * 3, 2000)) { console.log("余额不足，停止"); process.exit(1); }
  if (info["发送按钮"]?.disabled) { console.log("发送按钮不可用，跳过此项"); fs.writeFileSync(`${RES}paid-results/${id}.blocked.json`, JSON.stringify({ id, 原因: "发送按钮不可用" })); continue; }
  const s = run(["submit", id]);
  console.log((s.stdout || "").split("\n").filter((l) => /^(PASS|FAIL|存在|任务入库|已点击|60 秒)/.test(l.trim())).join("\n"));
  let ev = null; try { ev = JSON.parse(fs.readFileSync(`${RES}paid-results/${id}.json`, "utf8")); } catch {}
  if (!ev) { console.log("没有生成证据文件，继续下一项\n", (s.stderr || s.stdout || "").slice(-300)); fs.writeFileSync(`${RES}paid-results/${id}.blocked.json`, JSON.stringify({ id, 原因: "提交后无证据", 输出: (s.stdout || "").slice(-800) })); if (++fails >= 3) { console.log("连续 3 项失败，停止"); process.exit(1); } continue; }
  fails = 0;
  const net = ev.余额?.实际净扣_界面 ?? 0; spent += net;
  console.log(`净扣 ${net}，本批累计 ${spent}`);
}
console.log("\n批次完成，累计净扣", spent);
