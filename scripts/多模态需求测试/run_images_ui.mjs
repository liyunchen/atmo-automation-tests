// 图片模型 UI 自动化（海外版 Navos Global，不扣费：不点发送）
// 预期来源：模型参数用例_媒体目录直连与视频预估_2026-11-25.md 第 4 节（目录基线）
import fs from "node:fs";
import { open } from "./navos_ui.mjs";
import { ROOT, RES } from "./paths.mjs";

const u = await open();
const { c, sleep } = u;
const results = [];
const J = JSON.stringify;
const plain = (a) => [...new Set(a.filter((t) => !t.includes("::")))];
let cur = "";
const rec = (id, title, ok, detail) => {
  results.push({ model: cur, id, title, ok, detail });
  console.log(`${ok === null ? "SKIP" : ok ? "PASS" : "FAIL"}  [${cur}] ${id} ${title}${detail ? "\n      " + detail : ""}`);
};
const LIVE = JSON.parse(fs.readFileSync(ROOT + "fixtures/live-catalog/image-" + (process.env.NAVOS_REGION==="cn"?"cn":"global") + ".json", "utf8"));
const EXT = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif" };
const MODELS = LIVE.models.map((m) => {
  const n = m.nodes[0], P = n.parameters, R = n.references?.image || {};
  const mt = R.mimeTypes;
  return {
    abbr: m.id.replace(/gpt-image-/, "GPT").replace(/[^A-Za-z0-9.]/g, "").toUpperCase(), name: m.name,
    size: P.size?.allowed.map(String), fmt: P.output_format?.allowed, cnt: P.n?.allowed.map(String) ?? null,
    quality: P.quality?.allowed, bg: P.background?.allowed,
    def: { size: String(P.size?.default), fmt: P.output_format?.default ?? null, cnt: P.n ? String(P.n.default) : null },
    max: R.maxCount, ok: mt ? mt.map((x) => EXT[x]).filter(Boolean) : ["jpg", "png", "webp"], bad: mt ? ["gif"] : [], noMime: !mt,
  };
});
const IMG = { jpg: "ok_500x500.jpg", png: "ok_500x500.png", webp: "fmt_ok.webp", gif: "fmt_ok.gif" };
const AREA = ".home-input-area";
const same = (a, b) => a && J([...a].map(String).map((s) => s.toLowerCase()).sort()) === J([...b].map(String).map((s) => s.toLowerCase()).sort());

async function enterImageMode() {
  const t = await u.text();
  if (t.includes("图片生成 |")) return;
  if (t.includes("视频生成 |")) {
    const pos = await c.evaluate(`(()=>{const e=[...document.querySelectorAll('${AREA} .gen-chip__close')][0];const r=e.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
    await c.click(pos.x, pos.y); await sleep(1000);
  }
  await c.clickSel(".plus-btn"); await sleep(700);
  await c.clickText("图片生成"); await sleep(1500);
}
const imgModel = () => c.evaluate(`(document.querySelector('${AREA}').innerText.replace(/\\n+/g,' | ').match(/图片生成 \\| ([^|]+?) \\|/)||[])[1]`);
async function pickModel(name) {
  if ((await imgModel()) === name) return;
  await u.clearAll();
  await c.clickText(await imgModel()); await sleep(800);
  await c.clickText(name, { within: ".gms-popover" }); await sleep(1500);
  if ((await imgModel()) !== name) throw new Error("切换模型失败 " + name);
}
const chips = async () => {
  const t = await u.text();
  const after = t.split(/图片生成 \| [^|]+? \| /)[1] || "";
  const parts = after.split(" | ").map((s) => s.trim());
  const o = {};
  for (let i = 0; i + 1 < parts.length; i += 2) o[parts[i]] = parts[i + 1];
  return o;
};
async function readOptions(label) {
  const pos = await c.evaluate(`(()=>{const e=[...document.querySelectorAll('${AREA} *')].find(e=>e.children.length===0&&e.textContent.trim()===${J(label)}&&e.getBoundingClientRect().width>0);if(!e)return null;const p=e.parentElement.getBoundingClientRect();return {x:p.x+p.width/2,y:p.y+p.height/2}})()`);
  if (!pos) return null;
  await c.click(pos.x, pos.y); await sleep(800);
  const lines = await c.evaluate(`(()=>{const p=[...document.querySelectorAll('.gps-popover')].filter(e=>e.getBoundingClientRect().width>0&&e.innerText.split('\\n')[0].trim()===${J(label)}).pop();return p?p.innerText.split('\\n').map(s=>s.trim()).filter(Boolean).slice(1):null})()`);
  await c.click(pos.x, pos.y); await sleep(700);
  return lines;
}
async function accept(file, wait = 2200) { await u.clearAll(); return u.upload("图片", file, { wait }); }

try {
  await c.send("Page.bringToFront");
  await enterImageMode();
  console.log("入口:", await u.text());
  // 可选：node run_images_ui.mjs "Seedream 5.5" 只测指定模型
  const ONLY = process.argv.slice(2);
  for (const M of MODELS.filter((m) => !ONLY.length || ONLY.includes(m.name))) {
    cur = M.name;
    try {
      await pickModel(M.name);
      await u.clearAll();
      const id = (s) => `PM-${M.abbr}-${s}`;
      const ch = await chips();
      console.log("  工具栏:", J(ch));
      const defs = { size: ch["尺寸"] ?? null, fmt: ch["格式"] ?? null, cnt: ch["张数"] ?? null };
      rec(id("P-默认值"), `默认 尺寸${M.def.size} 格式${M.def.fmt} 张数${M.def.cnt}`, defs.size === M.def.size && defs.fmt === M.def.fmt && defs.cnt === M.def.cnt, `实际=${J(defs)}`);
      const sz = await readOptions("尺寸");
      rec(id("P-尺寸"), `尺寸选项=${J(M.size)}`, same(sz, M.size), `实际=${J(sz)}`);
      if (M.fmt) { const fm = await readOptions("格式"); rec(id("P-格式"), `输出格式选项=${J(M.fmt)}`, same(fm, M.fmt), `实际=${J(fm)}`); }
      else rec(id("P-格式"), "目录未声明输出格式，界面不应显示", ch["格式"] === undefined, `界面=${ch["格式"]}`);
      if (M.cnt) { const cn = await readOptions("张数"); rec(id("P-张数"), `张数选项=${J(M.cnt)}`, same(cn, M.cnt), `实际=${J(cn)}`); }
      else rec(id("P-张数"), "目录未声明张数，界面不应显示", ch["张数"] === undefined, `界面=${ch["张数"]}`);
      for (const [label, key] of [["质量", "quality"], ["背景", "bg"]]) {
        const has = ch[label] !== undefined;
        if (M[key]) {
          const o = await readOptions(label);
          rec(id(`P-${label}`), `${label}选项=${J(M[key])}`, same(o, M[key]), `实际=${J(o)}`);
        } else {
          rec(id(`P-${label}`), `${label}：目录未声明，界面不应显示`, !has, `界面${has ? "显示" : "未显示"}${has ? " 值=" + ch[label] : ""}`);
        }
      }

      // R-01 数量上限
      if (M.max == null) { rec(id("R-00"), "目录无参考图（仅文生图），仅记录界面是否有上传入口", null, `上传框=${J(await u.boxes())}`); } else {
      const many = await u.upload("图片", Array(M.max + 3).fill("ok_500x500.jpg"), { wait: 3000 + M.max * 200 });
      const n = await u.itemCount();
      rec(id("R-01"), `图片数量上限 ${M.max}（一次提交 ${M.max + 3} 张）`, n === M.max, `实际接纳=${n} 提示=${J(plain(many.toasts))}`);
      // R-03 / R-04 格式
      for (const f of M.ok) { const r = await accept(IMG[f]); rec(id("R-03"), `图片格式 ${f} 应放行`, r.added === 1, `新增=${r.added} 提示=${J(plain(r.toasts).filter((x) => !/^图片\d/.test(x)))}`); }
      for (const f of M.bad) { const r = await accept(IMG[f]); rec(id("R-04"), `图片格式 ${f} 应拒收`, r.added === 0, `新增=${r.added} 提示=${J(plain(r.toasts))}`); }
      for (const f of ["shape.svg", "fake_text.png"]) { const r = await accept(f); if (M.noMime && f === "shape.svg") rec(id("R-04"), `目录未限定格式：svg 的表现仅记录（放行=${r.added === 1}）`, null, `新增=${r.added} 提示=${J(plain(r.toasts))}`); else rec(id("R-04"), `非法/伪造格式 ${f} 应拒收`, r.added === 0, `新增=${r.added} 提示=${J(plain(r.toasts))}`); }
      }
      await u.clearAll();
    } catch (e) {
      rec("RUNNER", "执行异常", false, String(e.stack || e).slice(0, 400));
      await u.clearAll().catch(() => {});
    }
    fs.writeFileSync(RES + "mcd-ui-images.json", JSON.stringify(results, null, 2));
  }
} finally {
  await u.clearAll().catch(() => {});
  const pass = results.filter((r) => r.ok === true).length, fail = results.filter((r) => r.ok === false).length;
  console.log(`\n合计 ${results.length}：通过 ${pass} / 失败 ${fail}`);
  fs.writeFileSync(RES + "mcd-ui-images.json", JSON.stringify(results, null, 2));
  c.close();
}
