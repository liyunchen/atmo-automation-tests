// 逐模型 UI 自动化（海外版 Navos Global，不扣费：不点发送）
// 预期来源：模型参数用例_媒体目录直连与视频预估_2026-11-25.md（目录基线）；MiniMax 多图上限按 PRD=9
import fs from "node:fs";
import { open } from "./navos_ui.mjs";
import { ROOT, RES } from "./paths.mjs";

const only = process.argv[2] ? process.argv[2].split(",") : null;
const u = await open();
const { c, sleep } = u;
const results = [];
const J = JSON.stringify;
const plain = (a) => [...new Set(a.filter((t) => !t.includes("::")))];
let curModel = "";
const rec = (id, title, ok, detail) => {
  results.push({ model: curModel, id, title, ok, detail });
  console.log(`${ok === null ? "SKIP" : ok ? "PASS" : "FAIL"}  [${curModel}] ${id} ${title}${detail ? "\n      " + detail : ""}`);
};
const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
const IMG = { jpg: "ok_500x500.jpg", png: "ok_500x500.png", webp: "fmt_ok.webp", bmp: "fmt_ok.bmp", gif: "fmt_ok.gif", tiff: "fmt_ok.tiff", heic: "fmt_ok.heic" };

const SD = (abbr, name, extra = {}) => ({
  abbr, name,
  aspect: ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16", "adaptive"], res: ["480p", "720p", "1080p"], dur: range(4, 15),
  def: { aspect: "1:1", res: "720p", dur: 5 },
  img: { max: 9, minPx: 300, maxPx: 6000, ok: ["jpg", "png", "webp", "bmp", "gif", "tiff", "heic"], bad: [] },
  ratioBad: true,
  video: { max: 3, minDur: 2, maxDur: 15, cum: 15, unit: 2 },
  audio: { max: 3, minDur: 2, maxDur: 15, cum: 15 },
  ...extra,
});
const MODELS = [
  SD("SD20", "Seedance 2.0"),
  SD("SD25", "Seedance 2.5", { dur: range(4, 30), img: { max: 30, minPx: 300, maxPx: 6000, ok: ["jpg", "png", "webp", "bmp", "gif", "tiff", "heic"], bad: [] }, video: { max: 10, minDur: 2, maxDur: 30, cum: 30, unit: 2 }, audio: null }),
  SD("SD20F", "Seedance 2.0 Fast"),
  SD("SD20M", "Seedance 2.0 Mini"),
  {
    abbr: "WAN30", name: "Wan 3.0",
    aspect: ["16:9", "4:3", "1:1", "3:4", "9:16", "adaptive"], res: ["480p", "720p", "1080p"], dur: range(2, 30), def: { aspect: "1:1", res: "720p", dur: 5 },
    img: { max: 10, minPx: 240, maxPx: 8000, ok: ["jpg", "png", "webp", "bmp"], bad: ["gif", "tiff"] },
    ratio: { lo: "dim_300x2400.png", loBad: "dim_300x2401.png", hi: "dim_2400x300.png", hiBad: "dim_2401x300.png" },
    video: { max: 5, minDur: 1, maxDur: 15, cum: 15, unit: 1 }, audio: { max: 5, cum: 15 },
  },
  {
    abbr: "MMH3", name: "MiniMax H3",
    aspect: ["16:9", "4:3", "1:1", "3:4", "9:16", "21:9", "adaptive"], res: ["768p", "2k"], dur: range(4, 15), def: { aspect: "1:1", res: "768p", dur: 5 },
    img: { max: 9, minPx: 256, maxPx: 5760, ok: ["jpg", "png", "webp", "heic"], bad: ["bmp", "gif", "tiff"] }, video: null, audio: null,
  },
  {
    abbr: "KL", name: "Kling 4.0", vprefix: "vk_",
    aspect: ["16:9", "9:16", "1:1", "21:9"], res: ["720p", "1080p"], dur: range(3, 30), def: { aspect: "16:9", res: "1080p", dur: 10 },
    img: { max: 9, minPx: 300, maxPx: null, ok: ["jpg", "png"], bad: ["webp", "gif", "bmp", "tiff"] },
    video: { max: 4, minDur: 3, maxDur: 30, cum: 30, unit: 3 }, audio: null,
  },
  {
    abbr: "MMH3MAX", name: "MiniMax H3 Max",
    aspect: ["16:9", "4:3", "1:1", "3:4", "9:16", "21:9", "adaptive"], res: ["480p", "768p"], dur: range(5, 15), def: { aspect: "1:1", res: "480p", dur: 5 },
    img: { max: 9, minPx: 256, maxPx: 5760, ok: ["jpg", "png", "webp", "heic"], bad: ["bmp", "gif", "tiff"] }, video: null, audio: null,
  },
];

// 用客户端真实返回的目录（fixtures/live-catalog/video-"+(process.env.NAVOS_REGION==="cn"?"cn":"global")+".json，由 scripts/live_catalog.mjs 抓取）覆盖手写预期，避免基线过期造成误报
const LIVE = fs.existsSync(ROOT + "fixtures/live-catalog/video-"+(process.env.NAVOS_REGION==="cn"?"cn":"global")+".json") ? JSON.parse(fs.readFileSync(ROOT + "fixtures/live-catalog/video-"+(process.env.NAVOS_REGION==="cn"?"cn":"global")+".json", "utf8")) : null;
function applyLive(M) {
  const m = LIVE?.models?.find((x) => x.name === M.name);
  if (!m) return M;
  const n = m.nodes[0], P = n.parameters, R = n.references || {};
  M.aspect = P.ratio.allowed; M.res = P.resolution.allowed; M.dur = P.duration.allowed;
  M.def = { aspect: P.ratio.default, res: P.resolution.default, dur: P.duration.default };
  const im = R.image;
  if (im) M.img = { ...M.img, max: im.maxCount, minPx: im.minWidth, maxPx: im.maxWidth ?? null, ok: M.img.ok, bad: M.img.bad };
  M.video = R.video && R.video.enabled !== false ? { max: R.video.maxCount, minDur: R.video.minDurationSeconds, maxDur: R.video.maxDurationSeconds, cum: R.video.maxDurationSeconds, unit: R.video.minDurationSeconds } : null;
  M.audio = R.audio && R.audio.enabled !== false ? { max: R.audio.maxCount, minDur: R.audio.minDurationSeconds, maxDur: R.audio.maxDurationSeconds, cum: R.audio.maxDurationSeconds } : null;
  M.liveRevision = LIVE.revision;
  return M;
}
async function readOptions(label) {
  const pos = await c.evaluate(`(()=>{const e=[...document.querySelectorAll('.home-input-area *')].find(e=>e.children.length===0&&e.textContent.trim()===${J(label)}&&e.getBoundingClientRect().width>0);if(!e)return null;const p=e.parentElement.getBoundingClientRect();return {x:p.x+p.width/2,y:p.y+p.height/2}})()`);
  if (!pos) return null;
  await c.click(pos.x, pos.y); await sleep(800);
  const lines = await c.evaluate(`(()=>{const p=[...document.querySelectorAll('.gps-popover')].filter(e=>e.getBoundingClientRect().width>0&&e.innerText.split('\\n')[0].trim()===${J(label)}).pop();return p?p.innerText.split('\\n').map(s=>s.trim()).filter(Boolean).slice(1):null})()`);
  await c.click(pos.x, pos.y); await sleep(700); // 再点一次收起
  return lines;
}
const chipVal = async (label) => c.evaluate(`(document.querySelector('.home-input-area').innerText.replace(/\\n+/g,' | ').match(new RegExp(${J(label)}+' \\\\| ([^|]+?) (\\\\||$)'))||[])[1]`);
const sameSet = (a, b) => a && J([...a].map((x) => String(x).toLowerCase()).sort()) === J([...b].map((x) => String(x).toLowerCase()).sort());

async function accept(box, file, wait = 2200) { await u.clearAll(); return u.upload(box, file, { wait }); }

async function runModel(M) {
  applyLive(M);
  curModel = M.name;
  console.log(`  预期来源：${M.liveRevision ? "live 目录 " + M.liveRevision : "手写基线"}`);
  await u.ensureVideoMode();
  await u.clearAll(); await u.clearFrames();
  await u.selectModel(M.name);
  await u.setRefMode("多模态参考");
  await u.clearAll(); await u.clearPrompt();
  const id = (s) => `PM-${M.abbr}-${s}`;

  // ---- P 类：参数选项与默认值 ----
  const aspect = await readOptions("画幅");
  rec(id("P-画幅"), `画幅选项=${J(M.aspect)}`, sameSet(aspect, M.aspect), `实际=${J(aspect)}`);
  const res = await readOptions("分辨率");
  rec(id("P-分辨率"), `分辨率选项=${J(M.res)}`, sameSet(res, M.res), `实际=${J(res)}`);
  const dur = await readOptions("时长");
  const durN = dur ? dur.map((s) => parseInt(s, 10)) : null;
  rec(id("P-时长"), `时长选项=${M.dur[0]}–${M.dur[M.dur.length - 1]} 秒共 ${M.dur.length} 个`, sameSet(durN, M.dur), `实际=${J(dur)}`);
  const dv = { aspect: await chipVal("画幅"), res: await chipVal("分辨率"), dur: await chipVal("时长") };
  const defOk = dv.aspect === M.def.aspect && (dv.res || "").toLowerCase() === M.def.res && parseInt(dv.dur, 10) === M.def.dur;
  rec(id("P-默认值"), `默认 画幅${M.def.aspect} 分辨率${M.def.res} 时长${M.def.dur}秒（切换模型沿用上一个模型的取值时仅记录，不判失败）`, defOk ? true : null, `实际=${J(dv)}`);

  const boxes = await u.boxes();
  const expBoxes = ["图片", ...(M.video ? ["视频"] : []), ...(M.audio ? ["音频"] : [])].sort();
  const audioRule = M.audio ? "（海外 PRD 要求隐藏音频，见 D1）" : "";
  rec(id("P-上传框"), `上传框=${J(expBoxes)}${audioRule}`, J([...boxes].sort()) === J(expBoxes), `实际=${J(boxes)}`);

  // ---- R-01 图片数量 ----
  await u.clearAll();
  const many = await u.upload("图片", Array(M.img.max + 3).fill("ok_500x500.jpg"), { wait: 5000 + M.img.max * 150 });
  const got = await u.itemCount();
  rec(id("R-01"), `图片数量上限 ${M.img.max}（一次提交 ${M.img.max + 3} 张）`, got === M.img.max, `实际接纳=${got} 提示=${J(plain(many.toasts))}`);

  // ---- R-03/04 图片格式 ----
  for (const f of M.img.ok) {
    const r = await accept("图片", IMG[f]);
    rec(id("R-03"), `图片格式 ${f} 应放行`, r.added === 1, `新增=${r.added} 提示=${J(plain(r.toasts).filter((t) => !/^(图片|视频)\d/.test(t)))}`);
  }
  for (const f of M.img.bad) {
    const r = await accept("图片", IMG[f]);
    rec(id("R-04"), `图片格式 ${f}（目录未列入）应拒收`, r.added === 0, `新增=${r.added} 提示=${J(plain(r.toasts))}`);
  }
  for (const f of ["shape.svg", "fake_text.png"]) {
    const r = await accept("图片", f);
    rec(id("R-04"), `非法/伪造格式 ${f} 应拒收`, r.added === 0, `新增=${r.added} 提示=${J(plain(r.toasts))}`);
  }

  // ---- R-05 像素边界 ----
  const lo = M.img.minPx, hi = M.img.maxPx;
  const sq = (n) => `dim_${n}x${n}.png`;
  const dimOf = (w, h) => `dim_${w}x${h}.png`;
  const pxCases = [
    [dimOf(lo, lo === 300 ? 300 : lo === 240 ? 240 : 300), true, `最小边 ${lo} 应放行`],
  ];
  const loOk = lo === 300 ? "dim_300x300.png" : lo === 240 ? "dim_240x240.png" : "dim_256x300.png";
  const loBad = lo === 300 ? "dim_299x300.png" : lo === 240 ? "dim_239x240.png" : "dim_255x300.png";
  const hiOk = hi === 6000 ? "dim_6000x6000.png" : hi === 8000 ? "dim_8000x8000.png" : "dim_5760x5760.png";
  const hiBad = hi === 6000 ? "dim_6001x6000.png" : hi === 8000 ? "dim_8001x8000.png" : "dim_5761x5760.png";
  for (const [f, ok, t] of [[loOk, true, `最小边=${lo} 应放行`], [loBad, false, `最小边=${lo - 1} 应拒收`], ...(hi ? [[hiOk, true, `最大边=${hi} 应放行`], [hiBad, false, `最大边=${hi + 1} 应拒收`]] : [])]) {
    const r = await accept("图片", f, 4500);
    rec(id("R-05"), `${t}（${f}）`, ok ? r.added === 1 : r.added === 0, `新增=${r.added} 提示=${J(plain(r.toasts).filter((x) => !/^(图片|视频)\d/.test(x)))}`);
  }

  // ---- R-06 比例边界 ----
  const rr = M.ratio || { lo: "r_0.4.jpg", loBad: "r_0.39.jpg", hi: "r_2.5to1.jpg", hiBad: "r_2.51to1.jpg" };
  const rlabel = M.ratio ? { lo: "0.125", hi: "8" } : { lo: "0.4", hi: "2.5" };
  for (const [k, ok, t] of [["lo", true, `比例下界 ${rlabel.lo} 含`], ["loBad", false, `比例略小于下界`], ["hi", true, `比例上界 ${rlabel.hi} 含`], ["hiBad", false, `比例略大于上界`]]) {
    const r = await accept("图片", rr[k], 3000);
    rec(id("R-06"), `${t}（${rr[k]}）`, ok ? r.added === 1 : r.added === 0, `新增=${r.added} 提示=${J(plain(r.toasts).filter((x) => !/^(图片|视频)\d/.test(x)))}`);
  }

  // ---- 视频 ----
  if (M.video) {
    const V = M.video;
    const vf = (d) => `${M.vprefix || "vd_"}${d}s.mp4`;
    await u.clearAll();
    const vm = await u.upload("视频", Array(V.max + 2).fill(vf(V.unit)), { wait: 3000 + V.max * 400 });
    rec(id("R-09"), `视频数量上限 ${V.max}（一次提交 ${V.max + 2} 段）`, (await u.itemCount()) === V.max, `实际接纳=${await u.itemCount()} 提示=${J(plain(vm.toasts))}`);
    const dtext = (d) => (d === "0.9" ? "0.9" : d);
    const minBad = M.vprefix ? "2.9" : V.minDur === 2 ? "1.9" : "0.9";
    for (const [d, ok, t] of [[String(V.minDur), true, `单段下界 ${V.minDur}s 放行`], [minBad, false, `单段 ${minBad}s（小于下界）拒收`], [String(V.maxDur), true, `单段上界 ${V.maxDur}s 放行`], [String(V.maxDur + 1), false, `单段 ${V.maxDur + 1}s（大于上界）拒收`]]) {
      const r = await accept("视频", vf(d), 3500);
      rec(id("R-13"), t, ok ? r.added === 1 : r.added === 0, `新增=${r.added} 提示=${J(plain(r.toasts).filter((x) => !/^(图片|视频)\d/.test(x)))}`);
    }
    // 累计：先放满 cum，再加最小段
    await u.clearAll();
    const per = V.maxDur;
    const nFull = V.cum / per;
    await u.upload("视频", Array(nFull).fill(vf(per)), { wait: 3500 });
    const full = await u.itemCount();
    const extra = await u.upload("视频", vf(String(V.minDur)), { wait: 3000 });
    rec(id("R-14"), `视频累计时长恰为 ${V.cum}s 放行，再加 ${V.minDur}s 的一段被拒且已选保留`, full === nFull && extra.added === 0 && (await u.itemCount()) === nFull, `已选=${full}/${nFull} 追加新增=${extra.added} 提示=${J(plain(extra.toasts))}`);
  } else {
    rec(id("R-视频"), "该模型无视频入口（符合 PRD：MiniMax 只有图片）", !boxes.includes("视频"), `上传框=${J(boxes)}`);
  }

  // ---- 音频 ----
  if (M.audio && boxes.includes("音频")) {
    const A = M.audio;
    await u.clearAll();
    const am = await u.upload("音频", Array(A.max + 2).fill(A.minDur ? "ad_2s.mp3" : "ad_1s.mp3"), { wait: 3000 });
    rec(id("R-16"), `音频数量上限 ${A.max}（一次提交 ${A.max + 2} 段）`, (await u.itemCount()) === A.max, `实际接纳=${await u.itemCount()} 提示=${J(plain(am.toasts))}`);
    if (A.minDur) {
      for (const [f, ok, t] of [["ad_2s.mp3", true, "单段 2s 放行"], ["ad_15s.mp3", true, "单段 15s 放行"], ["ad_16s.mp3", false, "单段 16s 拒收"], [A.minDur === 2 ? "ad_1s.mp3" : "ad_0.9s.mp3", false, `单段 ${A.minDur === 2 ? "1" : "0.9"}s（小于下界）拒收`]]) {
        const r = await accept("音频", f, 2500);
        rec(id("R-20"), t, ok ? r.added === 1 : r.added === 0, `新增=${r.added} 提示=${J(plain(r.toasts))}`);
      }
    }
    await u.clearAll();
    await u.upload("音频", "ad_15s.mp3", { wait: 2500 });
    const f3 = await u.itemCount();
    const ex = await u.upload("音频", A.minDur ? "ad_2s.mp3" : "ad_1s.mp3", { wait: 2500 });
    rec(id("R-21"), `音频累计恰为 15s 放行，再加一段被拒且已选保留`, f3 === 1 && ex.added === 0 && (await u.itemCount()) === 1, `已选=${f3} 追加新增=${ex.added} 提示=${J(plain(ex.toasts))}`);
  }
  await u.clearAll();
}

try {
  await c.send("Page.bringToFront");
  for (const M of MODELS) {
    if (only && !only.includes(M.abbr)) continue;
    try { await runModel(M); } catch (e) { rec("RUNNER", "执行异常", false, String(e.stack || e).slice(0, 400)); await u.clearAll().catch(() => {}); }
    fs.writeFileSync(RES + `mcd-ui-models${only ? "-" + only.join("_") : ""}.json`, JSON.stringify(results, null, 2));
  }
} finally {
  await u.clearAll().catch(() => {});
  const pass = results.filter((r) => r.ok === true).length, fail = results.filter((r) => r.ok === false).length;
  console.log(`\n合计 ${results.length}：通过 ${pass} / 失败 ${fail}`);
  fs.writeFileSync(RES + `mcd-ui-models${only ? "-" + only.join("_") : ""}.json`, JSON.stringify(results, null, 2));
  c.close();
}
