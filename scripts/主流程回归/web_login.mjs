// 人工登录一次 Web，保存到持久化 profile，供 L5 Web 目标复用。
// 用法：NAVOS_WEB_BASE_URL=<首页> NAVOS_WEB_PROFILE_DIR=<目录> node scripts/主流程回归/web_login.mjs
// 打开有界面的 Chromium，等待页面 localStorage 出现 token（最长 15 分钟），出现后自动关闭并保存。
import { mkdirSync } from "node:fs";
import { chromium } from "playwright";

const url = process.env.NAVOS_WEB_BASE_URL;
const dir = process.env.NAVOS_WEB_PROFILE_DIR;
if (!url || !dir) { console.error("需要 NAVOS_WEB_BASE_URL 与 NAVOS_WEB_PROFILE_DIR"); process.exit(1); }
mkdirSync(dir, { recursive: true });

const ctx = await chromium.launchPersistentContext(dir, { headless: false, viewport: { width: 1440, height: 900 }, locale: "zh-CN" });
const page = ctx.pages()[0] ?? (await ctx.newPage());
await page.goto(url, { waitUntil: "domcontentloaded" });
console.log("已打开浏览器，请在窗口里登录。登录成功后会自动保存并关闭。");

const deadline = Date.now() + 15 * 60e3;
let ok = false;
while (Date.now() < deadline && !ok) {
  await page.waitForTimeout(2000);
  ok = await page.evaluate(() => { try { return !!JSON.parse(localStorage.getItem("aihubAigckeniuMain_UI") || "null")?.DATA?.token; } catch { return false; } }).catch(() => false);
}
console.log(ok ? "已登录，profile 已保存：" + dir : "15 分钟内未检测到登录，退出");
await page.waitForTimeout(3000);
await ctx.close();
process.exit(ok ? 0 : 1);
