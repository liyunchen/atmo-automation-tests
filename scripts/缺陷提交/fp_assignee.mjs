import { connectMain, sleep } from "../共用/cdp.mjs";
const name = process.argv[2] || "王立盛";
const c = await connectMain(9223, /project.feishu.cn/);
await c.send("Page.bringToFront");
const M=".semi-modal-wrap";
const y = await c.evaluate(`(()=>{const e=[...document.querySelectorAll('${M} *')].find(e=>e.children.length===0&&e.textContent.trim()==='经办人');e.scrollIntoView({block:'center'});const b=e.getBoundingClientRect();return b.y+b.height/2})()`);
await c.click(700, y); await sleep(800);
await c.send("Input.insertText", { text: name }); await sleep(1800);
const pos = await c.evaluate(`(()=>{const es=[...document.querySelectorAll('body *')].filter(e=>e.children.length===0&&e.textContent.trim()===${JSON.stringify(name)}&&e.getBoundingClientRect().width>0&&!e.closest('input'));return es.map(e=>{const b=e.getBoundingClientRect();return {x:b.x+b.width/2,y:b.y+b.height/2}})})()`);
console.log(JSON.stringify(pos));
const t = pos[pos.length-1]; await c.click(t.x, t.y); await sleep(800);
// 点击标题空白处提交选择
const ly = await c.evaluate(`(()=>{const e=[...document.querySelectorAll('${M} *')].find(e=>e.children.length===0&&e.textContent.trim()==='多个附件');const b=e.getBoundingClientRect();return {x:b.x+5,y:b.y+5}})()`);
await c.click(ly.x, ly.y); await sleep(600);
console.log(await c.evaluate(`document.querySelector('${M}').innerText.replace(/\\n+/g,' | ').match(/经办人[^|]*\\|[^|]*/)[0]`));
await c.screenshot("/tmp/s.png");
c.close();
