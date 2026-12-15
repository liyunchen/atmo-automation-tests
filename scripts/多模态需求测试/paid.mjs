// 扣费测试：prepare（配置界面，不发送）与 submit（点击发送并采集证据）。
// 用法：source ~/.config/navos-test/env.sh && node scripts/paid.mjs prepare V-SD20M-1
//       node scripts/paid.mjs submit V-SD20M-1        （只在用户确认后执行）
import fs from "node:fs";
import { open } from "./navos_ui.mjs";
import { ROOT, RES, HOME_URL } from "./paths.mjs";
import { balance, balanceChanges, findTask, taskById, logs, closeAll, j, CN } from "./paid_lib.mjs";

const [mode, id] = process.argv.slice(2);
const PLAN = JSON.parse(fs.readFileSync(RES + "paid-plan.json", "utf8"));
const item = PLAN.find((x) => x.id === id);
if (!item) { console.log("计划里没有", id); process.exit(1); }
const OUT = RES + "paid-results/";
fs.mkdirSync(OUT, { recursive: true });
const MARK = `PT-${id}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const u = await open();
const { c } = u;

async function applyVideo(it) {
  await u.ensureVideoMode();
  await u.clearAll(); await u.clearFrames();
  await u.selectModel(it.model);
  const frame = /首尾帧|仅首帧|仅尾帧/.test(it.mat);
  await u.setRefMode(frame ? "首尾帧参考" : "多模态参考");
  await u.clearAll(); await u.clearFrames();
  const set = async (l, v) => { if (v == null) return; for (let k = 0; k < 4; k++) { if (await u.setParam(l, String(v))) return; await sleep(1200); } throw new Error(`设置失败 ${l}=${v}`); };
  if (!frame) await set("画幅", it.ratio); await set("分辨率", it.res); await set("时长", it.dur + "秒"); await set("音频", it.audio); await set("水印", it.wm);
  await u.clearPrompt(); await u.typePrompt(`[${MARK}] 一只猫在草地上奔跑`);
  // 素材
  const m = it.mat;
  if (m === "1图") await u.upload("图片", "ok_500x500.jpg");
  else if (m === "2图") await u.upload("图片", ["ok_500x500.jpg", "w300x300.jpg"]);
  else if (m === "1段2秒视频") await u.upload("视频", "2110011724780969984_c46c021b.mp4", { wait: 2500 });
  else if (m === "1段2秒音频") await u.upload("音频", "ad_2s.mp3", { wait: 2500 });
  else if (m === "图+音频") { await u.upload("图片", "ok_500x500.jpg"); await u.upload("音频", "ad_2s.mp3", { wait: 2500 }); }
  else if (m === "图+视频+音频") { await u.upload("图片", "ok_500x500.jpg"); await u.upload("视频", "2110011724780969984_c46c021b.mp4", { wait: 2500 }); await u.upload("音频", "ad_2s.mp3", { wait: 2500 }); }
  else if (m === "图+视频") { await u.upload("图片", "ok_500x500.jpg"); await u.upload("视频", "2110011724780969984_c46c021b.mp4", { wait: 2500 }); }
  else if (m === "首尾帧(首+尾)") { await u.frameUpload("first", "ok_500x500.jpg"); await u.frameUpload("last", "w300x300.jpg"); }
  else if (m === "仅首帧") await u.frameUpload("first", "ok_500x500.jpg");
  else if (m === "仅尾帧") await u.frameUpload("last", "ok_500x500.jpg");
  else if (m === "失败退款图") await u.upload("图片", "失败退款的图片.png");
  await sleep(3000);
}

async function applyImage(it) {
  const t = await u.text();
  if (!t.includes("图片生成 |")) {
    if (t.includes("视频生成 |")) { const p = await c.evaluate(`(()=>{const r=document.querySelector('.home-input-area .gen-chip__close').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`); await c.click(p.x, p.y); await sleep(900); }
    await c.clickSel(".plus-btn"); await sleep(700); await c.clickText("图片生成"); await sleep(1500);
  }
  const cur = async () => (await u.text()).match(/图片生成 \| ([^|]+?) \|/)?.[1];
  if ((await cur()) !== it.model) { await u.clearAll(); await c.clickText(await cur()); await sleep(800); await c.clickText(it.model, { within: ".gms-popover" }); await sleep(1500); }
  await u.clearAll();
  const set = async (l, v) => { if (v == null) return; for (let k = 0; k < 4; k++) { if (await u.setParam(l, String(v))) return; await sleep(1200); } throw new Error(`设置失败 ${l}=${v}`); };
  await set("尺寸", it.size); await set("格式", it.fmt); await set("张数", it.n); await set("质量", it.q); await set("背景", it.bg);
  await u.clearPrompt(); await u.typePrompt(`[${MARK}] 一只猫在草地上奔跑`);
  if (it.mat === "1图") await u.upload("图片", "ok_500x500.jpg");
  else if (it.mat === "2图") await u.upload("图片", ["ok_500x500.jpg", "w300x300.jpg"]);
  else if (it.mat === "3图") await u.upload("图片", ["ok_500x500.jpg", "w300x300.jpg", "ok_500x500.png"]);
  else if (it.mat === "失败退款图") await u.upload("图片", "失败退款的图片.png");
  await sleep(2500);
}

const apply = () => (it_isImage() ? applyImage(item) : applyVideo(item));
function it_isImage() { return item.kind === "image"; }

if (mode === "prepare") {
  await c.send("Page.bringToFront");
  await c.send("Page.navigate", { url: HOME_URL }); await sleep(7000);
  const balApi0 = await u.balanceApi({ allowReload: true });
  await sleep(1500);
  await apply();
  const est = await u.estimate();
  const ui = balApi0.available;
  const bal = { batchSum: null };
  const sendBtn = await u.sendState();
  await c.screenshot(`${OUT}${id}-prepare.png`);
  console.log(JSON.stringify({ id, 配置: item, 界面预计积分: est === null ? null : Number(est), 计划预计: item.price, 余额_接口: ui, 发送按钮: sendBtn }, null, 1));
  await closeAll(); c.close();
  process.exit(0);
}

if (mode === "submit") {
  await c.send("Page.bringToFront");
  await c.send("Network.enable");
  const est = await u.estimate();
  const sendBtn = await u.sendState();
  if (sendBtn?.disabled) { console.log("发送按钮不可用，终止"); process.exit(2); }
  if (!(await u.promptText()).includes(MARK)) { console.log("提示词里没有标记，界面状态不对，终止"); process.exit(2); }
  const t0 = new Date(); const t0iso = new Date(t0.getTime() - 8 * 3600e3 + 8 * 3600e3).toISOString(); // 库里时间为东八区本地时间
  const local = (d) => d.toISOString().slice(0, 19); // 库内 created_at 为 UTC
  const readUi = async () => { const u2 = await open(); try { try { return (await u2.balanceApi({ allowReload: false })).available; } catch { return (await u2.balanceApi({ allowReload: true })).available; } } finally { try { u2.c.close(); } catch {} } };
  const ui0 = await readUi();
  const balBefore = { batchSum: ui0 };
  c.events.length = 0;
  await u.watchToasts();
  // 点击发送（只点一次）
  const pos = await c.evaluate(`(()=>{const b=document.querySelector('.home-input-area .send-btn');const r=b.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
  await c.click(pos.x, pos.y);
  if (item.double) { await sleep(120); await c.click(pos.x, pos.y); }
  const submittedAt = Date.now();
  console.log("已点击发送", new Date().toISOString(), "提交前余额(库)", balBefore.batchSum, "界面预计", est);

  // 采集网络：非估价的写请求 + Gateway ws 帧
  const net = [];
  const grab = async () => {
    for (const e of c.events) {
      if (e.method === "Network.requestWillBeSent" && e.params.request.method === "POST" && /navos-mind-server|\/api\//.test(e.params.request.url) && !/estimate|envelope|sentry/.test(e.params.request.url)) net.push({ t: "http", url: e.params.request.url.replace(/https:\/\/[^/]+/, ""), body: (e.params.request.postData || "").slice(0, 1500), rid: e.params.requestId });
      if (e.method === "Network.webSocketFrameSent" && /directTool|chat\.send|video|image|creative/i.test(e.params.response.payloadData)) net.push({ t: "ws-sent", data: e.params.response.payloadData.slice(0, 1500) });
    }
  };
  // 等任务入库
  let task = null;
  for (let i = 0; i < 40 && !task; i++) { await sleep(3000); const r = await findTask(MARK, local(new Date(submittedAt - 60e3))); task = r[0] || null; }
  await grab();
  if (!task) { const tt = await c.evaluate(`window.__seen`).catch(() => []); console.log("60 秒内库里没有出现任务，终止采集。界面提示:", JSON.stringify(tt)); fs.writeFileSync(`${OUT}${id}.json`, JSON.stringify({ id, item, 失败: "任务未入库", net }, null, 1)); process.exit(3); }
  const allTasks = await findTask(MARK, local(new Date(submittedAt - 60e3)));
  const dr0 = (j(task.metadata_json) || {}).deduct_result;
  const balAfterReserve = { batchSum: dr0 ? dr0.remaining_amount : null };
  console.log("任务入库", task.task_id, "状态", task.status, "账本", task.billing_status, task.points_amount, "| 预扣后余额(账本)", balAfterReserve.batchSum);

  // 等待完成（视频较慢，最长 15 分钟）
  let cur = task;
  const deadline = Date.now() + 15 * 60e3;
  while (Date.now() < deadline && !["succeeded", "failed", "canceled", "cancelled"].includes(String(cur.status))) { await sleep(10000); cur = await taskById(task.task_id); process.stdout.write(`\r状态 ${cur.status} 账本 ${cur.billing_status}   `); }
  console.log("");
  await sleep(15000); // 给结算/退款留时间
  cur = await taskById(task.task_id);
  const ui1 = await readUi();
  const balFinal = { batchSum: cur.remaining_amount };
  const changes = []; // 余额在中台，流水以账本和日志为准
  // 日志链：按 task_id 与 request_id
  const rids = new Set();
  for (const n of net) { const m = (n.body || n.data || "").match(/[0-9a-f]{32}/g); if (m) m.forEach((x) => rids.add(x)); }
  const startMs = submittedAt - 60e3;
  const lines = new Set();
  for (const k of [task.task_id, ...rids]) for (const l of await logs(k, startMs, Date.now(), 1000).catch(() => [])) lines.add(l);
  const chain = [...lines].sort();
  const flags = {
    reserve: chain.some((l) => /reserve|deduct|预扣/i.test(l)),
    create: chain.some((l) => /create_task|creative\.api\.create|navos-video-generation|generation/i.test(l)),
    settle: chain.some((l) => /settle|actual|结算/i.test(l)),
    refund: chain.some((l) => /refund|退款/i.test(l)),
    error: chain.filter((l) => / ERROR | WARNING /.test(l)).length,
  };
  const inputs = j(cur.inputs_json), result = j(cur.result_json), meta = j(cur.metadata_json);
  const ev = { id, item, 界面预计: est === null ? null : Number(est), 余额: { 界面_提交前: ui0, 账本_预扣后: balAfterReserve.batchSum, 账本_最终: balFinal.batchSum, 界面_最终: ui1, 预扣额: ui0 - balAfterReserve.batchSum, 实际净扣_账本: ui0 - balFinal.batchSum, 实际净扣_界面: ui0 - ui1 },
    任务: { task_id: cur.task_id, task_type: cur.task_type, provider: cur.provider, status: cur.status, started_at: cur.started_at, finished_at: cur.finished_at, error: j(cur.error_json) },
    账本: { points_amount: cur.points_amount, billing_status: cur.billing_status, remaining_amount: cur.remaining_amount, deduct_union_id: cur.deduct_union_id, refund_union_id: cur.refund_union_id, refund_attempt_count: cur.refund_attempt_count, last_error: cur.last_error, metadata: meta },
    请求参数_inputs_json: inputs, 结果_result_json: result, 网络: net, 余额流水: changes, 日志条数: chain.length, 日志标志: flags, 日志: chain.filter((l) => !/lock_busy|http_logging|OPTIONS/.test(l)).slice(0, 300) };
  // ---- 自动检查 ----
  const checks = []; const chk = (name, ok, detail) => checks.push({ name, ok, detail });
  const m3 = meta || {}, inp = inputs || {}, md = inp.metadata || {};
  const refundCase = item.id.includes("REFUND") && !item.id.startsWith("X-IMG");
  const MODEL_ID = { 'GPT Image 2.6 Sunburst': 'gpt-image-2.6-sunburst', 'GPT Image 2.6 Flare': 'gpt-image-2.6-flare', 'Nano Banana Pro': 'nano-banana-pro', 'Kling 4.0': 'kling-4.0', 'Seedream 5 Lite': 'seedream5-lite', 'Seedream 5.5': 'seedream5.5', 'Nano Banana 2': 'nano-banana-2' };
  const isImg = item.kind === 'image';
  if (isImg && !CN) chk("预扣点数 == 单价50×张数", cur.points_amount === 50 * (item.n || 1), `${cur.points_amount} vs ${50 * (item.n || 1)}`);
  else if (!isImg) chk("界面预计 == 账本预扣点数", ev.界面预计 === cur.points_amount, `${ev.界面预计} vs ${cur.points_amount}`);
  if (!isImg) chk("预扣额(接口余额差) == 账本预扣点数", b0(ev) === cur.points_amount, `${ev.余额.预扣额} vs ${cur.points_amount}`);
  if (isImg) chk("请求参数: 模型/尺寸/张数/格式/质量/背景", inp.model === MODEL_ID[item.model] && String(inp.size) === String(item.size) && (item.n == null || inp.n === item.n) && (item.fmt == null || [inp.output_format, inp.outputFormat].includes(item.fmt)) && (item.q == null || inp.quality === item.q) && (item.bg == null || inp.background === item.bg), JSON.stringify({ model: inp.model, size: inp.size, n: inp.n, output_format: inp.output_format, quality: inp.quality, background: inp.background }));
  else chk("请求参数: 模型/时长/画幅/分辨率/音频", inp.duration === item.dur && (/首尾帧|仅首帧|仅尾帧/.test(item.mat) ? md.ratio == null : md.ratio === item.ratio) && md.resolution === item.res && (item.audio == null || md.generate_audio === (item.audio === "开启")), JSON.stringify({ duration: inp.duration, ...md }));
  if (!CN) chk("日志链: 预扣与创建", flags.reserve && flags.create, JSON.stringify(flags));
  if (!refundCase) {
    chk("任务成功", cur.status === "succeeded", String(cur.status));
    chk("账本已结算", ["settled", "deducted"].includes(cur.billing_status), String(cur.billing_status));
    if (m3.actual_points != null) chk("退差额 == 预扣-实扣", Number(m3.refund_points || 0) === cur.points_amount - Number(m3.actual_points), `${m3.refund_points} vs ${cur.points_amount - m3.actual_points}`);
    chk("实际净扣(界面接口) == 实扣点数", (isImg ? ev.余额.实际净扣_界面 === cur.points_amount : (m3.actual_points == null || ev.余额.实际净扣_界面 === Number(m3.actual_points))), `${ev.余额.实际净扣_界面} vs ${m3.actual_points}`);
  } else {
    chk("任务失败", cur.status === "failed", String(cur.status));
    chk("预扣已全额退回", ["refunded"].includes(cur.billing_status) && ev.余额.实际净扣_界面 === 0, `${cur.billing_status} 净扣=${ev.余额.实际净扣_界面}`);
  }
  if (item.id.startsWith("X-IMG-REFUND")) chk("图片生成使用失败退款图（记录结果，不判失败）", true, `任务 ${cur.status}，账本 ${cur.billing_status}`);
  if (item.double) chk("连点只建 1 个任务", allTasks.length === 1, `任务数=${allTasks.length}`);
  ev.任务数 = allTasks.length; ev.checks = checks;
  function b0(e) { return e.余额.预扣额; }
  fs.writeFileSync(`${OUT}${id}.json`, JSON.stringify(ev, null, 1));
  try { await c.screenshot(`${OUT}${id}-final.png`); } catch {}
  for (const k of checks) console.log(`${k.ok ? "PASS" : "FAIL"}  ${k.name}  ${k.detail}`);
  if (checks.some((k) => !k.ok)) console.log("存在未通过项");
  const b = ev.余额; const m2 = meta || {};
  console.log(JSON.stringify({ id, 状态: cur.status, 账本状态: cur.billing_status, 界面预计: ev.界面预计, 账本点数: cur.points_amount, 预扣额: b.预扣额, 实扣点数: m2.actual_points, 退差额: m2.refund_points, 实际净扣_账本: b.实际净扣_账本, 实际净扣_界面: b.实际净扣_界面, 日志条数: chain.length, 日志标志: flags }, null, 1));
  await closeAll(); c.close();
  process.exit(checks.some((k) => !k.ok) ? 4 : 0);
}
console.log("用法: prepare|submit <id>");
