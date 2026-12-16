import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { chromium, type Browser, type Page } from "playwright";
import { assertWebLoggedIn } from "../fixtures/web-app.ts";

// 所有页面均由本地路由返回。仅模拟原有登录检查的布尔回执，不写入账号资料。
const home = "https://navos.test/1700/assistant/home";
const sidebar = '<aside class="left-sidebar"><div class="sidebar-bottom"><button class="user-profile">账号</button></div></aside>';
let browser: Browser;
let page: Page;
beforeAll(async () => { browser = await chromium.launch(); });
beforeEach(async () => {
  vi.stubEnv("NAVOS_WEB_BASE_URL", home);
  page = await browser.newPage({ offline: true });
  await page.route("**/*", route => route.fulfill({ contentType: "text/html", body: sidebar }));
  await page.goto(home);
});
afterEach(async () => { vi.restoreAllMocks(); vi.unstubAllEnvs(); await page.close(); });
afterAll(async () => { await browser.close(); });

it("有效登录直接复用，不弹提示", async () => {
  const notice = vi.fn();
  vi.spyOn(page, "evaluate").mockResolvedValue(true);
  await assertWebLoggedIn(page, 2000, notice);
  expect(notice).not.toHaveBeenCalled();
});
it("只有账号外观、没有有效登录不能放行", async () => {
  const notice = vi.fn();
  await expect(assertWebLoggedIn(page, 650, notice)).rejects.toThrow("[navos-web:deadline]");
  expect(notice).toHaveBeenCalledTimes(1);
});
it("首次登录等待期间只提示一次，回到原站并通过原有检查后继续", async () => {
  await page.goto("https://identity.test/login");
  const check = vi.spyOn(page, "evaluate").mockResolvedValue(true);
  const notice = vi.fn();
  const waiting = assertWebLoggedIn(page, 3500, notice);
  await vi.waitFor(() => expect(notice).toHaveBeenCalledOnce());
  expect(check).not.toHaveBeenCalled();
  await page.goto(home);
  await waiting;
  expect(notice).toHaveBeenCalledOnce();
  expect(check).toHaveBeenCalledOnce();
});
it.each(["wrong-region", "other-origin", "login", "hidden"])("%s 不能凭账号元素继续", async mode => {
  if (mode === "wrong-region") await page.goto(home.replace("1700", "1600"));
  if (mode === "other-origin") await page.goto(home.replace("navos.test", "elsewhere.test"));
  if (mode === "login") await page.setContent(sidebar + "<button>统一登录</button>");
  if (mode === "hidden") await page.setContent(`<div hidden>${sidebar}</div>`);
  const check = vi.spyOn(page, "evaluate").mockResolvedValue(true);
  await expect(assertWebLoggedIn(page, 350, vi.fn())).rejects.toThrow("[navos-web:deadline]");
  expect(check).not.toHaveBeenCalled();
});
it("窗口关闭立即停止，不继续等待或尝试业务", async () => {
  await page.close();
  await expect(assertWebLoggedIn(page, 300000, vi.fn())).rejects.toThrow("[navos-web:closed]");
});
it("非交互检查不允许通过人工登录修复 W-002", async () => {
  await expect(assertWebLoggedIn(page, 300)).rejects.toThrow("Web 页面未处于已登录态");
});
