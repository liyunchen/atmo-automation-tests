// 轻量 CDP 客户端：直接连接 Navos 主页面（Playwright connectOverCDP 在该 Electron 上会超时）
import fs from "node:fs";

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function connectMain(port = 9222, urlRe = /^https?:/) {
  const list = await (await fetch(`http://localhost:${port}/json`)).json();
  const t = list.find((x) => x.type === "page" && urlRe.test(x.url));
  if (!t) throw new Error("未找到 Navos 主页面");
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let id = 0;
  const pending = new Map();
  ws.onclose = () => { for (const [, f] of pending) f({ error: { message: 'ws closed' } }); pending.clear(); };
  ws.onmessage = (m) => {
    const d = JSON.parse(m.data);
    if (d.id && pending.has(d.id)) { pending.get(d.id)(d); pending.delete(d.id); }
  };
  const send = (method, params = {}) =>
    new Promise((res, rej) => {
      if (ws.readyState !== 1) return rej(new Error('ws closed'));
      const i = ++id;
      pending.set(i, (d) => (d.error ? rej(new Error(JSON.stringify(d.error))) : res(d.result)));
      ws.send(JSON.stringify({ id: i, method, params }));
    });
  const evaluate = async (expr) => {
    const r = await send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? "eval error");
    return r.result.value;
  };
  const screenshot = async (path) => {
    await send("Page.bringToFront");
    const r = await send("Page.captureScreenshot", { format: "png" });
    fs.writeFileSync(path, Buffer.from(r.data, "base64"));
  };
  const click = async (x, y) => {
    await send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
    for (const type of ["mousePressed", "mouseReleased"])
      await send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 });
  };
  // 按可见文本点击（取最深层、可见、文本完全匹配的元素）
  const clickText = async (text, { nth = 0, within = "body" } = {}) => {
    const rect = await evaluate(`(() => {
      const root=document.querySelector(${JSON.stringify(within)});
      const all=[...root.querySelectorAll('*')].filter(e=>{
        const r=e.getBoundingClientRect(); if(!r.width||!r.height) return false;
        return e.children.length===0 && e.textContent.trim()===${JSON.stringify(text)};
      });
      const e=all[${nth}]; if(!e) return null;
      e.scrollIntoView({block:'center'});
      const r=e.getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2};
    })()`);
    if (!rect) throw new Error("未找到文本: " + text);
    await click(rect.x, rect.y);
  };
  const clickSel = async (sel, nth = 0) => {
    const rect = await evaluate(`(() => {
      const e=[...document.querySelectorAll(${JSON.stringify(sel)})].filter(e=>e.getBoundingClientRect().width>0)[${nth}];
      if(!e) return null; const r=e.getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2};
    })()`);
    if (!rect) throw new Error("未找到选择器: " + sel);
    await click(rect.x, rect.y);
  };
  // 点击触发文件选择器，并把本地文件注入（不弹系统对话框）
  const events = [];
  const origOnMessage = ws.onmessage;
  ws.onmessage = (m) => { try { const d = JSON.parse(m.data); if (d.method) events.push(d); } catch {} origOnMessage(m); };
  await send("Page.enable"); await send("DOM.enable");
  await send("Page.setInterceptFileChooserDialog", { enabled: true });
  const uploadVia = async (triggerFn, files) => {
    events.length = 0;
    await triggerFn();
    for (let i = 0; i < 30; i++) {
      const ev = events.find((e) => e.method === "Page.fileChooserOpened");
      if (ev) {
        await send("DOM.setFileInputFiles", { files, backendNodeId: ev.params.backendNodeId });
        return true;
      }
      await sleep(100);
    }
    return false;
  };
  // 无 <input type=file> 的拖放目标：造临时 input 注入本地文件，再派发 drop 事件
  const dropFiles = async (selector, files) => {
    const r = await send("Runtime.evaluate", { expression: `(()=>{const i=document.createElement('input');i.type='file';i.multiple=true;i.id='__tmp_drop_input';i.style.display='none';document.body.appendChild(i);return i})()` });
    await send("DOM.setFileInputFiles", { files, objectId: r.result.objectId });
    return evaluate(`(()=>{const i=document.getElementById('__tmp_drop_input');const t=document.querySelector(${JSON.stringify(selector)});if(!t)return 'no target';const dt=new DataTransfer();[...i.files].forEach(f=>dt.items.add(f));for(const type of ['dragenter','dragover','drop']){t.dispatchEvent(new DragEvent(type,{bubbles:true,cancelable:true,dataTransfer:dt}))}i.remove();return dt.files.length})()`);
  };
  return { events, send, evaluate, screenshot, click, clickText, clickSel, uploadVia, dropFiles, url: t.url, close: () => ws.close() };
}
