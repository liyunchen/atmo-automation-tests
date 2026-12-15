import { connectMain, sleep } from "../共用/cdp.mjs";
const c = await connectMain(9223, /project.feishu.cn/);
await c.clickText("取消", { within: ".semi-modal-wrap" });
await sleep(1000);
console.log(await c.evaluate(`document.body.innerText.includes('存草稿')||document.body.innerText.includes('放弃')`));
await c.screenshot("/tmp/fp_cancel.png");
c.close();
