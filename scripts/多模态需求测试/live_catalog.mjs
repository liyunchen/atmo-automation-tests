// 从正在运行的 Navos 客户端抓取真实的 navos.mediaCatalog.get 响应，作为测试预期的真源
// 用法：[NAVOS_REGION=cn] node scripts/多模态需求测试/live_catalog.mjs  → fixtures/live-catalog/{video,image}-{global|cn}.json
import fs from "node:fs";
import { open } from "./navos_ui.mjs";
import { ROOT, REGION_TAG } from "./paths.mjs";

const u = await open();
const { c, sleep } = u;
await c.send("Network.enable");
const OUT = ROOT + "fixtures/live-catalog/";
fs.mkdirSync(OUT, { recursive: true });

function grab(kind) {
  const sent = c.events.filter((e) => e.method === "Network.webSocketFrameSent" && /navos\.mediaCatalog\.get/.test(e.params.response.payloadData) && new RegExp(`"kind":"${kind}"`).test(e.params.response.payloadData));
  const ids = sent.map((e) => JSON.parse(e.params.response.payloadData).id);
  const res = c.events.filter((e) => e.method === "Network.webSocketFrameReceived").map((e) => { try { return JSON.parse(e.params.response.payloadData); } catch { return null; } }).filter((p) => p && ids.includes(p.id) && p.ok);
  return res.length ? res[res.length - 1].payload : null;
}
async function leaveMode() {
  const has = await c.evaluate(`!!document.querySelector('.home-input-area .gen-chip__close')`);
  if (has) { const p = await c.evaluate(`(()=>{const r=document.querySelector('.home-input-area .gen-chip__close').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`); await c.click(p.x, p.y); await sleep(800); }
}
await leaveMode();
for (const [kind, label] of [["video", "视频生成"], ["image", "图片生成"]]) {
  await leaveMode();
  c.events.length = 0;
  await c.clickSel(".plus-btn"); await sleep(600);
  await c.clickText(label); await sleep(3500);
  const cat = grab(kind);
  if (!cat) { console.log(kind, "未抓到目录"); continue; }
  cat.__capturedAt = new Date().toISOString();
  fs.writeFileSync(`${OUT}${kind}-${REGION_TAG}.json`, JSON.stringify(cat, null, 1));
  console.log(kind, "revision", cat.revision, "模型数", cat.models.length, cat.models.map((m) => m.name).join(" / "));
}
c.close();
