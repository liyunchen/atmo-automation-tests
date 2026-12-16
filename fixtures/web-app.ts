/**
 * L5 Web 目标：用 Playwright Chromium 打开真实 Web 页面，接口与 electron-app.ts 的 NavosApp 对齐，
 * 让 specs/20 的同一套用例既能跑桌面客户端，也能跑 Web。
 *
 * 环境变量：
 *   NAVOS_L5_TARGET=web
 *   NAVOS_WEB_BASE_URL=https://test02-navos-pro-web.tec-develop.cn/1700/assistant/home   （打开的首页）
 *   NAVOS_WEB_PROFILE_DIR=<持久化 profile 目录>   （独立运行先用 scripts/主流程回归/web_login.mjs 登录）
 *   NAVOS_WEB_HEADLESS=1                           （可选，默认有界面）
 *
 * 登录态来自持久化 profile（等价于桌面端的 reuse-profile），不覆盖登录链路本身。
 * 同一 profile 不能被两个浏览器同时打开，所以 close() 后才能再次 launch（D-20-004 依赖这一点）。
 */
import { existsSync } from "node:fs";
import { chromium, type BrowserContext, type Page } from "playwright";

export const USER_INFO_KEY = "aihubAigckeniuMain_UI";

export function isWebTarget(): boolean {
  return (process.env.NAVOS_L5_TARGET ?? "").trim().toLowerCase() === "web";
}

export interface NavosWebApp {
  readonly context: BrowserContext;
  readonly profileDir: string;
  mainPage(timeoutMs?: number): Promise<Page>;
  close(): Promise<void>;
}

function requireEnv(name: string): string {
  const value = process.env[name]?.trim();

  if (!value) {
    throw new Error(`${name} 未配置（Web 目标必填）`);
  }

  return value;
}

export async function launchNavosWeb(): Promise<NavosWebApp> {
  const baseUrl = requireEnv("NAVOS_WEB_BASE_URL");
  const profileDir = requireEnv("NAVOS_WEB_PROFILE_DIR");

  if (!existsSync(profileDir)) {
    throw new Error(`NAVOS_WEB_PROFILE_DIR 不存在：${profileDir}。先运行 node scripts/主流程回归/web_login.mjs 人工登录一次`);
  }

  const context = await chromium.launchPersistentContext(profileDir, {
    headless: process.env.NAVOS_WEB_HEADLESS === "1",
    viewport: { width: 1440, height: 900 },
    locale: "zh-CN",
  });

  let page: Page | undefined;

  return {
    context,
    profileDir,
    async mainPage(timeoutMs = 60_000): Promise<Page> {
      if (page && !page.isClosed()) {
        return page;
      }

      page = context.pages()[0] ?? (await context.newPage());
      await page.goto(baseUrl, { waitUntil: "domcontentloaded", timeout: timeoutMs });
      await page.waitForFunction(() => document.body.innerText.trim().length > 0, undefined, { timeout: timeoutMs });

      return page;
    },
    async close(): Promise<void> {
      await context.close().catch(() => undefined);
    },
  };
}

// Atmo 只在套件首次启动时允许人工登录。统一登录可能临时跳转到其他站点，
// 仅在回到预期的国内版且账号入口可见后，才检查原有登录凭据是否存在。
async function accountVisible(page: Page, origin: string): Promise<boolean> {
  const url = new URL(page.url());
  return url.origin === origin && url.pathname.startsWith("/1700/") &&
    await page.locator("aside.left-sidebar .sidebar-bottom .user-profile").first().isVisible() &&
    !await page.getByText("统一登录", { exact: true }).first().isVisible();
}

export async function assertWebLoggedIn(page: Page, timeoutMs = 60_000, onSignInRequired?: () => void): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  const origin = onSignInRequired ? new URL(requireEnv("NAVOS_WEB_BASE_URL")).origin : undefined;
  let notified = false;

  while (Date.now() < deadline) {
    if (page.isClosed()) throw new Error("[navos-web:closed] 登录前测试窗口已关闭，请在执行设备上保持窗口打开并完成登录。");
    const visible = !origin || await accountVisible(page, origin).catch(() => false);
    const ok = visible && await page
      .evaluate((key: string) => {
        try {
          const parsed = JSON.parse(window.localStorage.getItem(key) ?? "null") as { DATA?: { token?: unknown } } | null;

          return typeof parsed?.DATA?.token === "string" && parsed.DATA.token.length > 0;
        } catch {
          return false;
        }
      }, USER_INFO_KEY)
      .catch(() => false);

    if (ok) {
      return;
    }

    if (onSignInRequired && !notified) {
      onSignInRequired();
      notified = true;
    }
    await new Promise((resolve) => setTimeout(resolve, Math.min(500, Math.max(0, deadline - Date.now()))));
  }

  if (onSignInRequired) throw new Error("[navos-web:deadline] 5 分钟内未确认网页登录，请在执行设备的测试窗口完成登录和企业选择。");
  throw new Error("Web 页面未处于已登录态：profile 里没有有效 token，需要重新运行 scripts/主流程回归/web_login.mjs 登录");
}
