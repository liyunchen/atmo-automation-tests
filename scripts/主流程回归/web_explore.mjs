// Web 探测：遍历侧边栏各页面，记录可交互元素清单（只读，不点击业务按钮）
import { chromium } from "playwright";
import fs from "node:fs";
const BASE = process.env.NAVOS_WEB_ORIGIN || "https://test02-navos-pro-web.tec-develop.cn";
const P = process.env.NAVOS_ROUTE_PREFIX || "1700";
const ctx = await chromium.launchPersistentContext(process.env.HOME + "/.navos-test-web-cn", { headless: true, viewport: { width: 1440, height: 900 }, locale: "zh-CN" });
const page = ctx.pages()[0] ?? (await ctx.newPage());
const errs = []; page.on("pageerror", (e) => errs.push(String(e).slice(0, 200)));
const fails = []; page.on("response", (r) => { if (r.status() >= 400 && !/sentry|log/.test(r.url())) fails.push(r.status() + " " + r.url().slice(0, 140)); });
async function inventory() {
  return page.evaluate(() => {
    const vis = (e) => { const r = e.getBoundingClientRect(); const s = getComputedStyle(e); return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.opacity !== "0"; };
    const sel = 'button, a[href], [role=button], [role=tab], [role=menuitem], [role=switch], [role=checkbox], input, textarea, select, [contenteditable=true], [class*=card][tabindex], [class*=-item][tabindex]';
    return [...document.querySelectorAll(sel)].filter(vis).map((e) => ({
      tag: e.tagName.toLowerCase(), cls: (e.className?.toString() || "").split(" ").filter(Boolean).slice(0, 2).join("."),
      text: (e.innerText || e.getAttribute("aria-label") || e.getAttribute("placeholder") || e.getAttribute("title") || "").trim().replace(/\s+/g, " ").slice(0, 40),
      href: e.getAttribute("href") || undefined, role: e.getAttribute("role") || undefined,
    }));
  });
}
await page.goto(`${BASE}/${P}/assistant/home`, { waitUntil: "domcontentloaded" }); await page.waitForTimeout(6000);
const nav = await page.evaluate(() => [...document.querySelectorAll("aside.left-sidebar .sidebar-nav .nav-item")].map((e) => (e.innerText || "").trim()));
console.log("侧边栏:", nav.join(" / "));
const out = { capturedAt: new Date().toISOString(), nav, pages: {} };
for (const name of nav) {
  await page.goto(`${BASE}/${P}/assistant/home`, { waitUntil: "domcontentloaded" }); await page.waitForTimeout(3000);
  errs.length = 0; fails.length = 0;
  await page.locator("aside.left-sidebar .sidebar-nav .nav-item", { hasText: name }).first().click().catch((e) => console.log("点击失败", name));
  await page.waitForTimeout(5000);
  const items = await inventory();
  out.pages[name] = { url: page.url().replace(BASE, ""), items, pageErrors: [...errs], httpFails: [...new Set(fails)].slice(0, 10) };
  await page.screenshot({ path: `结果/主流程回归/web探测/${name.replace(/[\/\s&]/g, "_")}.png` });
  console.log(`[${name}] ${out.pages[name].url}  可交互 ${items.length}  页面错误 ${errs.length}  HTTP失败 ${out.pages[name].httpFails.length}`);
}
// 设置各子页
await page.goto(`${BASE}/${P}/settings`, { waitUntil: "domcontentloaded" }); await page.waitForTimeout(4000);
const snav = await page.evaluate(() => [...document.querySelectorAll(".settings-nav-item")].map((e) => e.innerText.trim()));
for (const name of snav) {
  errs.length = 0; fails.length = 0;
  await page.locator(".settings-nav-item", { hasText: name }).first().click(); await page.waitForTimeout(3000);
  const items = await inventory();
  out.pages["设置·" + name] = { url: page.url().replace(BASE, ""), items, pageErrors: [...errs], httpFails: [...new Set(fails)].slice(0, 10) };
  await page.screenshot({ path: `结果/主流程回归/web探测/设置_${name}.png` });
  console.log(`[设置·${name}] ${out.pages["设置·" + name].url}  可交互 ${items.length}  页面错误 ${errs.length}  HTTP失败 ${out.pages["设置·" + name].httpFails.length}`);
}
fs.writeFileSync("结果/主流程回归/web探测/inventory-cn-web.json", JSON.stringify(out, null, 1));
await ctx.close();
