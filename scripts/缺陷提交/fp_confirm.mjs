import { connectMain, sleep } from "../共用/cdp.mjs";
const c = await connectMain(9223, /project.feishu.cn/);
await c.send("Page.bringToFront");
await c.clickText("确认创建", { within: ".semi-modal-wrap" });
await sleep(3500);
console.log("modal still open:", await c.evaluate(`!!document.querySelector('.semi-modal-wrap')&&document.querySelector('.semi-modal-wrap').innerText.includes('确认创建')`));
console.log(await c.evaluate(`JSON.stringify([...document.querySelectorAll('[class*=toast],[class*=message],[class*=Toast]')].map(e=>e.innerText).filter(Boolean).slice(0,3))`));
await c.screenshot("/tmp/s.png");
c.close();
