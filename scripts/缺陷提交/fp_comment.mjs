import { connectMain, sleep } from "../共用/cdp.mjs";
const c = await connectMain(9223, /project.feishu.cn/);
await c.clickText("评论/备注"); await sleep(2500);
console.log(await c.evaluate(`document.body.innerText.replace(/\\n+/g,' | ').slice(0,1500)`));
c.close();
