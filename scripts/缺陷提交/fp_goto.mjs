import { connectMain, sleep } from "../共用/cdp.mjs";
const c = await connectMain(9223, /project.feishu.cn/);
await c.send("Page.navigate", { url: "https://project.feishu.cn/whk32o/story/detail/7167090874" });
await sleep(7000);
await c.clickText("缺陷管理");
await sleep(2500);
console.log(await c.evaluate(`location.href`));
c.close();
