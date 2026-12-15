// 在飞书项目「新建缺陷」弹窗里填写表单；默认不提交，传 --submit 才点「确认创建」
import fs from "node:fs";
import { connectMain, sleep } from "../共用/cdp.mjs";

const bug = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const submit = process.argv.includes("--submit");
const c = await connectMain(9223, /project.feishu.cn/);
await c.send("Page.bringToFront");
const M = ".semi-modal-wrap";

const has = (t) => c.evaluate(`[...document.querySelectorAll('*')].some(e=>e.children.length===0&&e.textContent.trim()===${JSON.stringify(t)}&&e.getBoundingClientRect().width>0)`);
if (!(await has("缺陷详情")) && !(await has("缺陷详情列表"))) { await c.clickText("缺陷管理"); await sleep(2500); }
if (!(await has("缺陷详情"))) {
  for (let i = 0; i < 4 && !(await has("新建缺陷")); i++) { await c.clickText("新增", { nth: 0 }); await sleep(1200); }
  await c.clickText("新建缺陷");
  await sleep(3000);
}

const labelY = async (label) => c.evaluate(`(()=>{const e=[...document.querySelectorAll('${M} *')].find(e=>e.children.length===0&&e.textContent.trim()===${JSON.stringify(label)}&&e.getBoundingClientRect().width>0);if(!e)return null;e.scrollIntoView({block:'center'});const b=e.getBoundingClientRect();return b.y+b.height/2})()`);
async function fieldClick(label, dy = 0) {
  const y = await labelY(label);
  if (y == null) throw new Error("no label " + label);
  await c.click(700, y + dy);
  await sleep(900);
}
async function pickOption(text) {
  const r = await c.evaluate(`(()=>{const all=[...document.querySelectorAll('body *')].filter(e=>e.textContent.trim()===${JSON.stringify(text)}&&e.getBoundingClientRect().width>0&&!e.closest('input,textarea'));const pref=all.filter(e=>e.closest('[class*=option],[class*=Option],[class*=dropdown],[class*=popover]'));const pool=pref.length?pref:all;const e=pool[pool.length-1];if(!e)return null;const b=e.getBoundingClientRect();return {x:b.x+b.width/2,y:b.y+b.height/2,n:pool.length}})()`);
  if (!r) throw new Error("no option " + text);
  await c.click(r.x, r.y);
  await sleep(700);
}
const key = (k, code) => c.send("Input.dispatchKeyEvent", { type: "keyDown", key: k, code: k, windowsVirtualKeyCode: code, text: k === "Enter" ? "\r" : undefined })
  .then(() => c.send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code: k, windowsVirtualKeyCode: code }));

// 1 名称
await c.evaluate(`document.querySelector('${M} .semi-modal-body, ${M}').scrollTop=0`);
await fieldClick("缺陷名称");
await c.send("Input.insertText", { text: bug.title });
await sleep(400);

// 2 关联需求（若为待填则选当前需求）
const rel = await c.evaluate(`document.querySelector('${M}').innerText.replace(/\\n+/g,' | ')`);
console.log("关联需求区:", rel.match(/关联需求[^|]*\|[^|]*/)?.[0]);

// 3 描述：定位每个分区标题下方第一行并校验光标
{ // 先激活编辑器（首次点击会展开工具栏并使布局下移）
  const y0 = await labelY("重现步骤");
  await c.click(560, y0 + 24);
  await sleep(900);
}
async function focusSection(sec) {
  const y = await labelY(sec);
  if (y == null) throw new Error("no section " + sec);
  for (const dy of [24, 20, 28, 32]) {
    await c.click(560, y + dy);
    await sleep(500);
    await c.click(560, y + dy);
    await sleep(500);
    const ok = await c.evaluate(`(()=>{const s=getSelection();if(!s.anchorNode)return false;const n=s.anchorNode.nodeType===3?s.anchorNode.parentElement:s.anchorNode;const b=document.activeElement;return !!(b&&b.closest&&b.closest('.semi-modal-wrap')&&(b.isContentEditable||b.tagName==='TEXTAREA'))})()`);
    const info = await c.evaluate(`(()=>{const s=getSelection();const n=s.anchorNode;return n?((n.nodeType===3?n.parentElement:n).closest('li,p,div')||{}).innerText:null})()`);
    console.log("  ", sec, "dy", dy, "focus", ok, "行内容:", JSON.stringify(info));
    if (ok) return true;
  }
  return false;
}
for (const [sec, lines] of [["重现步骤", bug.steps], ["测试结果", bug.actual], ["期望结果", bug.expected]]) {
  if (!(await focusSection(sec))) throw new Error("无法聚焦 " + sec);
  for (let i = 0; i < lines.length; i++) {
    await c.send("Input.insertText", { text: lines[i] });
    if (i < lines.length - 1) await key("Enter", 13);
  }
  await sleep(400);
}

// 4 下拉字段（逐项校验，失败重试）
const fieldVal = (label) => c.evaluate(`(()=>{const t=document.querySelector('${M}').innerText.replace(/\\n+/g,' | ');const m=t.match(new RegExp(${JSON.stringify(label)}+' \\\\|([^|]*)'));return m?m[1].trim():null})()`);
for (const [label, val] of [["发现阶段", bug.stage], ["优先级", bug.priority], ["Bug端分类", bug.side]]) {
  for (let t = 0; t < 4; t++) {
    if ((await fieldVal(label)) === val) break;
    await fieldClick(label);
    await sleep(300);
    try { await pickOption(val); } catch (e) { console.log("  重试", label, String(e.message)); }
    await sleep(500);
  }
  const v = await fieldVal(label);
  console.log(label, "=", v);
  if (v !== val) throw new Error(`${label} 设置失败: ${v}`);
}

// 5 经办人
for (let t = 0; t < 3; t++) {
  if ((await fieldVal("经办人")) === bug.assignee) break;
  await fieldClick("经办人");
  await c.send("Input.insertText", { text: bug.assignee });
  await sleep(1800);
  const cand = await c.evaluate(`(()=>{const es=[...document.querySelectorAll('body *')].filter(e=>e.children.length===0&&e.textContent.trim()===${JSON.stringify(bug.assignee)}&&e.getBoundingClientRect().width>0&&!e.closest('input'));return es.map(e=>{const b=e.getBoundingClientRect();return {x:b.x+b.width/2,y:b.y+b.height/2}})})()`);
  if (cand.length) { const t2 = cand[cand.length - 1]; await c.click(t2.x, t2.y); await sleep(800); }
  const ly = await c.evaluate(`(()=>{const e=[...document.querySelectorAll('${M} *')].find(e=>e.children.length===0&&e.textContent.trim()==='多个附件');const b=e.getBoundingClientRect();return {x:b.x+5,y:b.y+5}})()`);
  await c.click(ly.x, ly.y); await sleep(600);
}
console.log("经办人 =", await fieldVal("经办人"));
if ((await fieldVal("经办人")) !== bug.assignee) throw new Error("经办人设置失败");

await c.screenshot("/tmp/fp_form_bottom.png");
await c.evaluate(`document.querySelector('${M} .semi-modal-body')&&(document.querySelector('${M} .semi-modal-body').scrollTop=0)`);
await sleep(300);
await c.screenshot("/tmp/fp_form_top.png");
console.log(await c.evaluate(`document.querySelector('${M}').innerText.replace(/\\n+/g,' | ').slice(0,1800)`));
if (submit) {
  await c.clickText("确认创建", { within: M });
  await sleep(3000);
  await c.screenshot("/tmp/fp_after_submit.png");
  console.log("已提交");
}
c.close();
