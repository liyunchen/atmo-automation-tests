// 估价采集（不提交、不扣费）：遍历每个模型的参数与素材组合，记录界面「预计积分」与估价接口请求/响应
// 预期来源：fixtures/live-catalog/*.json（客户端真实目录）。全程不点击发送。
import fs from "node:fs";
import { open } from "./navos_ui.mjs";
import { ROOT, RES } from "./paths.mjs";

const only = process.argv[2] ? process.argv[2].split(",") : null;
let u = await open();
let c = u.c;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
await c.send("Network.enable");
async function reopen() { try { c.close(); } catch {} for (let i = 0; i < 20; i++) { try { u = await open(); c = u.c; await c.send("Network.enable"); return; } catch { await sleep(3000); } } throw new Error('无法重连客户端'); }
const VID = JSON.parse(fs.readFileSync(ROOT + "fixtures/live-catalog/video-"+(process.env.NAVOS_REGION==="cn"?"cn":"global")+".json", "utf8"));
const IMGC = JSON.parse(fs.readFileSync(ROOT + "fixtures/live-catalog/image-"+(process.env.NAVOS_REGION==="cn"?"cn":"global")+".json", "utf8"));
const OUT = RES + "mcd-estimates.json";
const out = fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, "utf8")) : { video: {}, image: {} };
const save = () => fs.writeFileSync(OUT, JSON.stringify(out, null, 1));
const J = JSON.stringify;
const PROMPT = "一只猫在草地上奔跑";

/** 改一次参数后等待估价请求返回，返回 {dom, req, res}；参数未生效或估价未出时重试 */
async function measure(change) {
  for (let attempt = 0; attempt < 3; attempt++) {
    c.events.length = 0;
    const ok = await change();
    let rid = null, req = null;
    for (let i = 0; i < 36; i++) {
      await sleep(250);
      const rq = c.events.filter((e) => e.method === "Network.requestWillBeSent" && /\/estimate/.test(e.params.request.url) && e.params.request.method === "POST" && /metadata|prompt/.test(e.params.request.postData || "")).pop();
      if (rq) { rid = rq.params.requestId; req = rq.params.request.postData; if (c.events.some((e) => e.method === "Network.loadingFinished" && e.params.requestId === rid)) break; }
      else if (i >= 6 && ok) break; // 值未变化时不会发请求
    }
    let res = null;
    if (rid) { try { const b = await c.send("Network.getResponseBody", { requestId: rid }); res = JSON.parse(b.body); } catch (e) { res = { error: String(e).slice(0, 120) }; } }
    let dom = null;
    for (let i = 0; i < 12 && dom === null; i++) { dom = await u.estimate(); if (dom === null) await sleep(250); }
    if (ok !== false && dom !== null) return { ok, dom: Number(dom), req: req ? JSON.parse(req) : null, res };
    if (attempt === 2) return { ok, dom: dom === null ? null : Number(dom), req: req ? JSON.parse(req) : null, res };
    await sleep(600);
  }
}
const brief = (m) => ({
  dom: m.dom, ok: m.ok,
  points: m.res?.data?.points_amount ?? null, usd: m.res?.data?.estimated_amount_usd ?? null,
  code: m.res?.code, msg: m.res?.code === 200 ? undefined : m.res?.msg || m.res?.error,
  req: m.req ? { duration: m.req.duration, ...(m.req.metadata || {}), hasContent: !!(m.req.content || m.req.references || m.req.images) } : null,
  basis: m.res?.data?.pricing_basis,
});

async function prepVideo(name, mode = "多模态参考") {
  await u.ensureVideoMode();
  await u.clearAll(); await u.clearFrames();
  await u.selectModel(name);
  await u.setRefMode(mode);
  await u.clearAll(); await u.clearFrames();
  if (!(await u.promptText()).includes("猫")) { await u.clearPrompt(); await u.typePrompt(PROMPT); }
  await sleep(1500);
}
async function resetDefaults(node) {
  const P = node.parameters;
  const d = { "画幅": P.ratio.default, "分辨率": P.resolution.default, "时长": P.duration.default + "秒" };
  for (const [l, v] of Object.entries(d)) await u.setParam(l, v);
  if (P.generate_audio) await u.setParam("音频", P.generate_audio.default ? "开启" : "关闭");
  if (P.watermark) await u.setParam("水印", P.watermark.default ? "开启" : "关闭");
}

async function videoModel(m) {
  const node = m.nodes[0], P = node.parameters;
  const R = { baseline: null, sweeps: {}, grid: [], materials: [], errors: [] };
  await prepVideo(m.name);
  await resetDefaults(node);
  R.baseline = brief(await measure(async () => { await u.clearPrompt(); await u.typePrompt(PROMPT); return true; }));
  console.log(`[${m.name}] 基线`, J(R.baseline));

  // 单因素扫描
  const sweeps = [["画幅", P.ratio.allowed], ["分辨率", P.resolution.allowed], ["时长", P.duration.allowed.map((d) => d + "秒")]];
  if (P.generate_audio) sweeps.push(["音频", ["开启", "关闭"]]);
  if (P.watermark) sweeps.push(["水印", ["开启", "关闭"]]);
  for (const [label, opts] of sweeps) {
    R.sweeps[label] = [];
    for (const o of opts) {
      const r = brief(await measure(() => u.setParam(label, o)));
      R.sweeps[label].push({ value: o, ...r });
    }
    await resetDefaults(node);
    console.log(`[${m.name}] 扫描 ${label}:`, R.sweeps[label].map((x) => `${x.value}=${x.dom ?? "∅"}`).join(" "));
  }

  // 价格相关因素全组合：分辨率 × 时长 × 音频
  const audios = P.generate_audio ? ["开启", "关闭"] : [null];
  for (const res of P.resolution.allowed) {
    await u.setParam("分辨率", res); await sleep(2500);
    for (const au of audios) {
      if (au) await u.setParam("音频", au);
      for (const d of P.duration.allowed) {
        const r = brief(await measure(() => u.setParam("时长", d + "秒")));
        R.grid.push({ resolution: res, audio: au, duration: d, ...r });
      }
    }
  }
  await resetDefaults(node);
  console.log(`[${m.name}] 网格 ${R.grid.length} 项，估价失败 ${R.grid.filter((x) => x.dom === null).length}`);

  // 素材状态（基线参数）
  const mat = async (tag, fn) => { const r = brief(await measure(fn)); R.materials.push({ tag, ...r }); console.log(`[${m.name}] 素材 ${tag}: ${r.dom ?? "∅"} ${r.msg || ""}`); };
  await prepVideo(m.name); await resetDefaults(node);
  await mat("无素材", async () => true);
  await mat("1张图片(多模态参考)", async () => { await u.upload("图片", "ok_500x500.jpg"); return true; });
  if (node.references?.video?.enabled !== false && (await u.boxes()).includes("视频")) { await u.clearAll(); await mat("1段5秒视频(多模态参考)", async () => { await u.upload("视频", "vd_5s.mp4", { wait: 2500 }); return true; }); }
  if ((await u.boxes()).includes("音频")) { await u.clearAll(); await mat("1段5秒音频(多模态参考)", async () => { await u.upload("音频", "ad_5s.mp3", { wait: 2500 }); return true; }); }
  await u.clearAll();
  await mat("图片+视频+音频", async () => { await u.upload("图片", "ok_500x500.jpg"); if ((await u.boxes()).includes("视频")) await u.upload("视频", "vd_5s.mp4", { wait: 2500 }); if ((await u.boxes()).includes("音频")) await u.upload("音频", "ad_5s.mp3", { wait: 2500 }); return true; });
  await u.clearAll();
  // 首尾帧
  await u.setRefMode("首尾帧参考"); await sleep(800);
  await mat("首尾帧-仅首帧", async () => { await u.frameUpload("first", "ok_500x500.jpg"); return true; });
  await mat("首尾帧-首帧+尾帧", async () => { await u.frameUpload("last", "w300x300.jpg"); return true; });
  await u.clearFrames();
  await u.setRefMode("多模态参考"); await u.clearAll();
  return R;
}

async function imageMode() {
  const t = await u.text();
  if (t.includes("图片生成 |")) return;
  if (t.includes("视频生成 |")) { const p = await c.evaluate(`(()=>{const r=document.querySelector('.home-input-area .gen-chip__close').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`); await c.click(p.x, p.y); await sleep(1000); }
  await c.clickSel(".plus-btn"); await sleep(700); await c.clickText("图片生成"); await sleep(1500);
}
const imgModel = () => c.evaluate(`(document.querySelector('.home-input-area').innerText.replace(/\\n+/g,' | ').match(/图片生成 \\| ([^|]+?) \\|/)||[])[1]`);

async function imageModel(m) {
  await imageMode();
  if ((await imgModel()) !== m.name) { await u.clearAll(); await c.clickText(await imgModel()); await sleep(800); await c.clickText(m.name, { within: ".gms-popover" }); await sleep(1500); }
  await u.clearAll();
  await u.clearPrompt(); await u.typePrompt(PROMPT); await sleep(1500);
  const P = m.nodes[0].parameters;
  const map = { size: "尺寸", output_format: "格式", n: "张数", quality: "质量", background: "背景" };
  const present = {};
  for (const [k, l] of Object.entries(map)) if (P[k] && P[k].ui !== false) present[k] = l;
  const R = { baseline: null, sweeps: {}, grid: [], materials: [] };
  const reset = async () => { for (const [k, l] of Object.entries(present)) await u.setParam(l, String(P[k].default)); };
  await reset();
  R.baseline = brief(await measure(async () => { await u.clearPrompt(); await u.typePrompt(PROMPT); return true; }));
  console.log(`[${m.name}] 基线`, J(R.baseline));
  if (R.baseline.dom === null && R.baseline.points === null) { console.log(`[${m.name}] 图片界面无估价，跳过扫描`); await u.clearAll(); return { noEstimate: true }; }
  for (const [k, l] of Object.entries(present)) {
    R.sweeps[l] = [];
    for (const o of P[k].allowed) { const r = brief(await measure(() => u.setParam(l, String(o)))); R.sweeps[l].push({ value: String(o), ...r }); }
    await reset();
    console.log(`[${m.name}] 扫描 ${l}:`, R.sweeps[l].map((x) => `${x.value}=${x.dom ?? "∅"}`).join(" "));
  }
  // 全组合：尺寸 × 张数 × 质量（其余取默认）
  const dims = ["size", "n", "quality"].filter((k) => present[k]);
  const combos = dims.reduce((acc, k) => acc.flatMap((a) => P[k].allowed.map((v) => ({ ...a, [k]: String(v) }))), [{}]);
  for (const cb of combos) {
    let last = null;
    for (const [k, v] of Object.entries(cb)) last = await u.setParam(present[k], v);
    const r = brief(await measure(async () => true));
    R.grid.push({ ...cb, ...r });
  }
  await reset();
  console.log(`[${m.name}] 网格 ${R.grid.length} 项`);
  const mat = async (tag, fn) => { const r = brief(await measure(fn)); R.materials.push({ tag, ...r }); console.log(`[${m.name}] 素材 ${tag}: ${r.dom ?? "∅"}`); };
  await mat("无素材", async () => true);
  await mat("1张参考图(图生图)", async () => { await u.upload("图片", "ok_500x500.jpg"); return true; });
  await mat("2张参考图", async () => { await u.upload("图片", "w300x300.jpg"); return true; });
  await u.clearAll();
  return R;
}

try {
  await c.send("Page.bringToFront");
  for (const m of VID.models) {
    if (m.name === "Viral Clone") continue;
    if (only && !only.includes(m.name)) continue;
    for (let a = 0; a < 3; a++) { try { out.video[m.name] = await videoModel(m); break; } catch (e) { console.log(`[${m.name}] 异常(第${a + 1}次)`, String(e.stack || e).slice(0, 200)); out.video[m.name] = { error: String(e).slice(0, 300) }; await sleep(8000); await reopen(); } }
    save();
  }
  for (const m of IMGC.models) {
    if (only && !only.includes(m.name)) continue;
    for (let a = 0; a < 2; a++) { try { out.image[m.name] = await imageModel(m); break; } catch (e) { console.log(`[${m.name}] 异常(第${a + 1}次)`, String(e.stack || e).slice(0, 200)); out.image[m.name] = { error: String(e).slice(0, 300) }; await sleep(8000); await reopen(); } }
    save();
  }
} finally {
  out.meta = { app: "navos 100.0.41 Global", videoRevision: VID.revision, imageRevision: IMGC.revision, capturedAt: new Date().toISOString(), prompt: PROMPT, note: "只读采集，未点击发送，未扣费" };
  save();
  await u.clearAll().catch(() => {}); await u.clearFrames().catch(() => {});
  c.close();
}
