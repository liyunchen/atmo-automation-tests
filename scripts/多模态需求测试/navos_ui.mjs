// Navos 首页视频生成 UI 公共操作（海外版，不点击发送）
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { connectMain, sleep } from "../共用/cdp.mjs";

export { ROOT, RES, CN } from "./paths.mjs";
import { ROOT } from "./paths.mjs";
export const F = ROOT + "fixtures/media-catalog/";
export const AREA = ".home-input-area";

import { execSync } from "node:child_process";
export async function open() {
  try { execSync(`osascript -e 'tell application "navos" to activate'`, { timeout: 8000 }); } catch {}
  await new Promise((r) => setTimeout(r, 1200));
  const c = await connectMain(9222);
  await c.send("Page.bringToFront");
  const text = () => c.evaluate(`document.querySelector('${AREA}').innerText.replace(/\\n+/g,' | ')`);
  const popOpen = () => c.evaluate(`[...document.querySelectorAll('.gms-popover')].some(e=>e.getBoundingClientRect().width>0)`);
  const curModel = () => c.evaluate(`(document.querySelector('${AREA}').innerText.replace(/\\n+/g,' | ').match(/视频生成 \\| ([^|]+?) \\|/)||[])[1]`);
  const curMode = () => c.evaluate(`(document.querySelector('${AREA}').innerText.replace(/\\n+/g,' | ').match(/参考方式 \\| ([^|]+?) \\|/)||[])[1]`);
  const itemCount = () => c.evaluate(`document.querySelectorAll('.attachment-grid__item').length`);
  const refNames = () => c.evaluate(`[...document.querySelectorAll('.attachment-grid__reference-name')].map(e=>e.innerText.trim())`);
  const boxes = () => c.evaluate(`[...document.querySelectorAll('.attachment-grid__add')].filter(e=>e.getBoundingClientRect().width>0).map(e=>e.getAttribute('aria-label'))`);

  async function ensureVideoMode() {
    if ((await text()).includes("视频生成 |")) return;
    if (await c.evaluate(`!!document.querySelector('${AREA} .gen-chip__close')`)) {
      const p = await c.evaluate(`(()=>{const r=document.querySelector('${AREA} .gen-chip__close').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
      await c.click(p.x, p.y); await sleep(900);
    }
    for (let i = 0; i < 30; i++) { if (await c.evaluate(`!![...document.querySelectorAll('.plus-btn')].find(e=>e.getBoundingClientRect().width>0)`)) break; await sleep(500); }
    const menuOpen = () => c.evaluate(`[...document.querySelectorAll('*')].some(e=>e.children.length===0&&e.textContent.trim()==='视频生成'&&e.getBoundingClientRect().width>0)`);
    for (let i = 0; i < 40; i++) { if (await c.evaluate(`!!document.querySelector('.home-input-area .tiptap')`)) break; await sleep(500); }
    await sleep(2500);
    let opened = await menuOpen();
    for (let a = 0; a < 6 && !opened; a++) {
      await c.clickSel(".plus-btn");
      for (let i = 0; i < 12 && !opened; i++) { await sleep(500); opened = await menuOpen(); }
      if (!opened) await sleep(2500);
    }
    if (!opened) throw new Error("「+」菜单打不开");
    await c.clickText("视频生成"); await sleep(1000);
  }
  async function clearAll() {
    for (let i = 0; i < 60; i++) {
      if (!(await itemCount())) break;
      await c.evaluate(`document.querySelector('.attachment-grid__del').click()`);
      await sleep(120);
    }
  }
  async function selectModel(name, { keep = false } = {}) {
    if ((await curModel()) === name) return;
    if (!keep) await clearAll();
    if (!(await popOpen())) { await c.clickText(await curModel()); await sleep(800); }
    await c.evaluate(`(()=>{const p=document.querySelector(".gms-popover");const e=[...p.querySelectorAll("*")].find(x=>x.children.length===0&&x.textContent.trim()===${JSON.stringify(name)});if(e)e.scrollIntoView({block:"center"})})()`); await sleep(400);
    await c.clickText(name, { within: ".gms-popover" });
    await sleep(1500);
    if ((await curModel()) !== name) throw new Error("切换模型失败: " + name);
  }
  async function setRefMode(mode) {
    const cur = await curMode();
    if (cur === mode) return;
    await c.clickText(cur); await sleep(600);
    await c.clickText(mode, { within: ".gps-popover" }); await sleep(900);
  }
  const watchToasts = () => c.evaluate(`window.__seen=[]; if(!window.__mo){window.__mo=new MutationObserver(ms=>{for(const m of ms)for(const n of m.addedNodes){if(n.nodeType===1&&n.classList&&n.classList.contains('el-message'))window.__seen.push(n.innerText.trim())}});window.__mo.observe(document.body,{childList:true,subtree:true})} 1`);
  /** files: 文件名或数组；box: 图片/视频/音频 或自定义 trigger */
  async function upload(box, files, { wait = 1800 } = {}) {
    const list = (Array.isArray(files) ? files : [files]).map((f) => F + f);
    const before = await itemCount();
    await watchToasts();
    const has = await c.evaluate(`!![...document.querySelectorAll('${AREA} .attachment-grid__add[aria-label="${box}"]')].find(e=>e.getBoundingClientRect().width>0)`);
    if (!has) return { added: 0, toasts: [], blocked: true };
    const ok = await c.uploadVia(() => c.clickSel(`${AREA} .attachment-grid__add[aria-label="${box}"]`), list);
    if (!ok) return { added: (await itemCount()) - before, toasts: await c.evaluate(`window.__seen`), blocked: true };
    await sleep(wait);
    return { added: (await itemCount()) - before, toasts: await c.evaluate(`window.__seen`) };
  }
  const sendState = () => c.evaluate(`(()=>{const b=document.querySelector('${AREA} .send-btn');return b?{disabled:/send-btn--disabled/.test(b.className)}:null})()`);
  const typePrompt = async (t) => { await c.evaluate(`(()=>{const el=document.querySelector('${AREA} .tiptap');el.focus();const r=document.createRange();r.selectNodeContents(el);r.collapse(false);const s=getSelection();s.removeAllRanges();s.addRange(r);return 1})()`); await sleep(300); await c.send('Input.insertText', { text: t }); await sleep(400); };
  const promptHtml = () => c.evaluate(`document.querySelector('${AREA} .tiptap').innerHTML.replace(/ data-[a-z-]+="[^"]*"/g,'').slice(0,800)`);
  // 首尾帧使用 Electron 原生文件对话框：改写 electronAPI.dialog.showOpenDialog 返回指定文件
  const setDialog = (files) => c.evaluate(`(()=>{electronAPI.dialog.showOpenDialog=async()=>({canceled:false,filePaths:${JSON.stringify(files.map((f) => F + f))}});return 1})()`);
  const frameUpload = async (role, file) => {
    await setDialog([file]); await watchToasts();
    await c.clickSel(`.kfbox--${role} .kfbox__btn`); await sleep(1800);
    return { toasts: await c.evaluate(`window.__seen`), filled: await frameFilled(role), src: await frameSrc(role) };
  };
  const frameFilled = (role) => c.evaluate(`!!document.querySelector('.kfbox--${role}.kfbox--filled')`);
  const frameSrc = (role) => c.evaluate(`(document.querySelector('.kfbox--${role} img')||{}).src||null`);
  const clearFrames = async () => { for (const r of ['first','last']) { if (await frameFilled(r)) { await c.evaluate(`document.querySelector('.kfbox--${r} .kfbox__delete').click()`); await sleep(300); } } };
  const clearPrompt = async () => { await c.clickSel(`${AREA} .tiptap`); await c.evaluate(`document.execCommand('selectAll');document.execCommand('delete');1`); await sleep(300); };
  const chips = () => c.evaluate(`[...document.querySelectorAll('${AREA} .tiptap .chip__attach-name')].map(e=>e.innerText.trim())`);
  const promptText = () => c.evaluate(`document.querySelector('${AREA} .tiptap').innerText`);
  const gridSeq = () => c.evaluate(`[...document.querySelectorAll('.attachment-grid--reference > *')].filter(e=>e.getBoundingClientRect().width>0).sort((a,b)=>{const A=a.getBoundingClientRect(),B=b.getBoundingClientRect();return (Math.abs(A.y-B.y)>10)?A.y-B.y:A.x-B.x}).map(e=>e.classList.contains('attachment-grid__add')?'＋'+e.getAttribute('aria-label'):(e.querySelector('.attachment-grid__reference-name')||{}).innerText)`);
  const thumbWidths = () => c.evaluate(`[...document.querySelectorAll('.attachment-grid__item img')].map(i=>i.naturalWidth)`);
  // 输入 @ 必须用真实键盘事件才会触发引用建议；再点选指定素材
  const mentionPick = async (name) => {
    await c.evaluate(`(()=>{const el=document.querySelector('${AREA} .tiptap');el.focus();const r=document.createRange();r.selectNodeContents(el);r.collapse(false);const s=getSelection();s.removeAllRanges();s.addRange(r);return 1})()`);
    await sleep(200);
    await c.send("Input.dispatchKeyEvent", { type: "keyDown", key: "@", code: "Digit2", text: "@", unmodifiedText: "@", windowsVirtualKeyCode: 50, modifiers: 8 });
    await c.send("Input.dispatchKeyEvent", { type: "keyUp", key: "@", code: "Digit2", windowsVirtualKeyCode: 50, modifiers: 8 });
    await sleep(900);
    await c.clickText(name, { within: ".tippy-box" });
    await sleep(500);
  };
  // 参数栏：滚动到可见后点击对应 gps-trigger，再在其弹层里点选项
  const paramTrigger = (label) => `(()=>{const es=[...document.querySelectorAll('${AREA} .gps-trigger')].filter(e=>e.querySelector('.gps-trigger__label')&&e.querySelector('.gps-trigger__label').textContent.trim()===${JSON.stringify(label)});const e=es[es.length-1];if(!e)return null;e.scrollIntoView({inline:'center',block:'nearest'});const b=e.getBoundingClientRect();return {x:b.x+b.width/2,y:b.y+b.height/2}})()`;
  const paramValue = (label) => c.evaluate(`(()=>{const es=[...document.querySelectorAll('${AREA} .gps-trigger')].filter(e=>e.querySelector('.gps-trigger__label')&&e.querySelector('.gps-trigger__label').textContent.trim()===${JSON.stringify(label)});const e=es[es.length-1];return e?e.innerText.split('\\n')[1]:null})()`);
  const paramOptions = async (label) => {
    const p = await c.evaluate(paramTrigger(label)); if (!p) return null;
    await c.click(p.x, p.y); await sleep(600);
    const o = await c.evaluate(`(()=>{const p=[...document.querySelectorAll('.gps-popover')].filter(e=>e.getBoundingClientRect().width>0&&e.innerText.split('\\n')[0].trim()===${JSON.stringify(label)}).pop();return p?[...p.querySelectorAll('.gps-item__label')].map(e=>e.innerText.trim()):null})()`);
    await c.click(p.x, p.y); await sleep(400);
    return o;
  };
  const setParam = async (label, option) => {
    if ((await paramValue(label)) === option) return true;
    const p = await c.evaluate(paramTrigger(label)); if (!p) return false;
    await c.click(p.x, p.y); await sleep(500);
    const r = await c.evaluate(`(()=>{const p=[...document.querySelectorAll('.gps-popover')].filter(e=>e.getBoundingClientRect().width>0&&e.innerText.split('\\n')[0].trim()===${JSON.stringify(label)}).pop();if(!p)return null;const e=[...p.querySelectorAll('.gps-item__label')].find(e=>e.innerText.trim()===${JSON.stringify(option)});if(!e)return null;e.scrollIntoView({block:'center'});const b=e.getBoundingClientRect();return {x:b.x+b.width/2,y:b.y+b.height/2}})()`);
    if (!r) { await c.click(p.x, p.y); return false; }
    await c.click(r.x, r.y); await sleep(700);
    return (await paramValue(label)) === option;
  };
  const estimate = () => c.evaluate(`(()=>{const t=document.querySelector('${AREA}').innerText.replace(/\\n+/g,' | ');return (t.match(/预计 \\| (\\d+) \\| 积分/)||[])[1]||null})()`);
  // 余额：积分在中台，用客户端同一个接口取（POST navos-mind-server-vip .../balancebatch/query/balance）。
  // Authorization 只能从客户端自己的请求里取：首次调用时刷新页面抓一次，缓存到 ~/.config/navos-test/balance-auth.json（权限 600）。
  const AUTHF = process.env.HOME + (process.env.NAVOS_REGION === "cn" ? "/.config/navos-test/balance-auth-cn.json" : "/.config/navos-test/balance-auth.json");
  const readAuth = () => { try { return JSON.parse(fs.readFileSync(AUTHF, "utf8")); } catch { return null; } };
  const captureAuth = async () => {
    await c.send("Network.enable"); c.events.length = 0;
    await c.send("Page.reload");
    for (let i = 0; i < 60; i++) {
      await sleep(500);
      const rq = c.events.find((x) => x.method === "Network.requestWillBeSent" && x.params.request.method === "POST" && /balancebatch\/query\/balance/.test(x.params.request.url));
      if (rq) { const a = { url: rq.params.request.url, auth: rq.params.request.headers.Authorization, gray: rq.params.request.headers["X-Cf-Gray-Key"], body: rq.params.request.postData }; fs.writeFileSync(AUTHF, JSON.stringify(a), { mode: 0o600 }); await sleep(2500); return a; }
    }
    throw new Error("没抓到余额请求");
  };
  const balanceApi = async ({ allowReload = false } = {}) => {
    let a = readAuth();
    const call = async (a) => c.evaluate(`fetch(${JSON.stringify(a.url)},{method:'POST',headers:{'Authorization':${JSON.stringify(a.auth)},'X-Cf-Gray-Key':${JSON.stringify(a.gray || "")},'Content-Type':'application/json'},body:${JSON.stringify(a.body)}}).then(r=>r.json())`);
    let r = a ? await call(a).catch(() => null) : null;
    if (!(r && r.data) && allowReload) { a = await captureAuth(); r = await call(a); }
    if (!(r && r.data)) throw new Error("余额接口调用失败：" + JSON.stringify(r).slice(0, 120));
    return { available: r.data.available_balance, total: r.data.total_balance, batches: (r.data.batches || []).map((b) => ({ id: b.id, remaining: b.remaining_amount, expires: b.expires_at })), requestId: r.resp_common?.request_id };
  };
  return { balanceApi, paramOptions, setParam, paramValue, estimate, mentionPick, setDialog, frameUpload, frameFilled, frameSrc, clearFrames, clearPrompt, chips, promptText, gridSeq, thumbWidths, typePrompt, promptHtml, c, text, curModel, curMode, itemCount, refNames, boxes, ensureVideoMode, clearAll, selectModel, setRefMode, upload, sendState, watchToasts, sleep };
}
