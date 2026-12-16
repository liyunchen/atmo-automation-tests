import {desktopHooks, desktopRun, guidedRun, webRun, ready, step, beforeSend, received, markSkipped, shot} from "../../fixtures/windows-run.ts";
/**
 * 模块 22：主流程回归（L5）。同一套用例跑 Web（NAVOS_L5_TARGET=web）和桌面端（NAVOS_L5_TARGET=desktop）
 *
 * 覆盖思路：先用 scripts/主流程回归/web_explore.mjs 探测出每个页面的可交互元素（结果/主流程回归/web探测/inventory-cn-web.json），
 * 再按「应点尽点」补齐：每个入口点进去、每个弹层打开再关闭、每种发起会话的方式各跑一次。
 *
 * 会产生费用的用例（按当前平台、模型和素材计费）：
 *   W-030 GLM 5.3 Flash 新会话、W-031 DeepSeek V4.1 Flash 新会话、W-032 同会话切 Qwen 3.8 Flash 追问、
 *   W-033 技能发起会话、W-034 数字员工发起会话、W-035 图片生成（Seedream 5 Lite）、W-036 视频生成（Seedance 2.0 480P 5s），
 *   W-037～039 参考图生成图片、参考图或视频生成视频
 *   模型都选列表里倍率最低的几档。
 *
 * 不做的写操作（只打开、只读或打开后取消）：删除资源/会话（除非 NAVOS_E2E_CLEANUP=1，只删本轮 e2e 会话）、
 * 卸载技能、聘用/解聘员工、创建定时任务、邀请成员、额度管理、补充积分、公开分享、切换语言、改开关、生成企业报告。
 *
 * 运行：NAVOS_L5_TARGET=web NAVOS_WEB_BASE_URL=... NAVOS_WEB_PROFILE_DIR=... NAVOS_ROUTE_PREFIX=1700 \
 *       node scripts/框架/run-layer.mjs L5 specs/主流程回归/22-main-flow.spec.ts
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resolve } from "node:path";
import { caseTitle, waitFor } from "../../fixtures/helpers.ts";
import { assertWebLoggedIn, isWebTarget, launchNavosWeb, type NavosWebApp } from "../../fixtures/web-app.ts";
import { launchNavosApp, type NavosApp } from "../../fixtures/electron-app.ts";
import { createAuthProvider } from "../../fixtures/auth-provider.ts";
import type { Locator, Page, Response as PlaywrightResponse } from "playwright";

// 目标：NAVOS_L5_TARGET=web（Chromium 打开 Web）或 desktop（启动桌面客户端，复用已登录 profile）
const DESKTOP = (process.env.NAVOS_L5_TARGET ?? "").trim().toLowerCase() === "desktop";
const RUN = process.env.NAVOS_TEST_LAYER === "L5" && (isWebTarget() || DESKTOP);
const describeWeb = RUN ? describe : describe.skip;
const PREFIX = process.env.NAVOS_ROUTE_PREFIX?.trim() || "1700";
const GLOBAL = PREFIX === "1600"; // 1600 = 海外版，1700 = 国内版

/**
 * 生成用例的模型与参数（都选便宜的）。
 * Web（国内）：只有 Seedream 5 Lite 与 Seedance 2.0；桌面端模型更全、参数带标签并显示「预计」积分。
 * capImage：图片单价（国内 350、海外 50 积分/张）；视频上限优先取界面「预计」，取不到时用 cap。
 */
const GEN = DESKTOP
  ? {
      image: GLOBAL ? "Nano Banana 2" : "Seedream 5 Lite",
      capImage: GLOBAL ? 50 : 350,
      video: "Seedance 2.0 Mini",
      videoParams: [["分辨率", "480p"], ["时长", "4秒"], ["音频", "关闭"]] as Array<[string, string]>,
      videoLabel: "Seedance 2.0 Mini 480p 4秒 静音",
    }
  : {
      image: "Seedream 5 Lite",
      capImage: 350,
      video: "Seedance 2.0",
      videoParams: [["分辨率", "480p"], ["时长", "5秒"]] as Array<[string, string]>,
      videoLabel: "Seedance 2.0 480P 5s",
    };
const CASE_TIMEOUT_MS = 180_000;
const interactiveWeb = webRun && process.env.NAVOS_WEB_INTERACTIVE_LOGIN === "1" && process.env.NAVOS_WEB_HEADLESS !== "1";
const webLoginTimeout = 300_000;
const START_TIMEOUT_MS = desktopRun ? 740_000 : CASE_TIMEOUT_MS + (interactiveWeb ? webLoginTimeout : 0);
const PAID_TIMEOUT_MS = 1_320_000; // 视频参考一轮实测约 9.5 分钟，媒体回填与结算再等 3～8 分钟
const RUN_ID = `e2e${Date.now().toString(36)}`;
const FIXTURE_IMAGE = resolve("fixtures/media-catalog/ok_500x500.jpg");
// 真实画面的参考图（本账号 Seedream 生成的橘猫图）；合成的纯色图会被智能体判定为无内容而不提交生成
const FIXTURE_REAL_IMAGE = resolve("fixtures/media-catalog/real_cat.jpg");
const FIXTURE_VIDEO = resolve("fixtures/media-catalog/2110011724780969984_c46c021b.mp4"); // 2 秒，用户提供的可用素材
const USER_INFO_KEY = "aihubAigckeniuMain_UI";

/** 便宜模型（2026-12 test02 列表倍率）：厂商分组为 null 表示在一级列表 */
const MODELS = {
  glmFlash: { name: "GLM 5.3 Flash", vendor: "智谱" },
  deepseekFlash: { name: "DeepSeek V4.1 Flash 1017", vendor: "DeepSeek" },
  qwenFlash: { name: "Qwen 3.8 Flash", vendor: "通义千问" },
  titan: { name: "钛极 ultra", vendor: null },
} as const;

describeWeb(`模块 22 主流程（L5 / ${DESKTOP ? "桌面端" : "Web"}）`, () => {
  let app: NavosWebApp | NavosApp;
  let page: Page;
  desktopHooks(() => page);
  const pageErrors: string[] = [];
  const serverErrors: string[] = [];
  /** 本轮新建的会话（标题关键字 → 会话 URL） */
  const sessions: Record<string, string> = {};
  const historyChat = (key: "A" | "B"): HistoryChat => ({ key, marker: `[${RUN_ID}-${key}]`, url: sessions[key]! });
  let lastBalance: { value: number; at: number } | null = null;

  async function launch(initial = false): Promise<void> {
    if (DESKTOP) {
      const auth = createAuthProvider();
      auth.preflight();
      app = await launchNavosApp({ extraArgs: auth.launchArgs() });
      page = await app.mainPage();
      await auth.afterLaunch(page);
      await auth.assertLoggedIn(page);
      await ready(page);
    } else {
      // W-002 重开后必须独立证明登录态保持，不能再次提示登录来修复测试结果。
      const allowLogin = initial && interactiveWeb;
      app = await launchNavosWeb().catch((error) => {
        if (!allowLogin) throw error;
        throw new Error("[navos-web:browser] 无法启动测试浏览器，请检查安装并关闭占用测试目录的其他窗口。");
      });
      page = await app.mainPage().catch((error) => {
        if (!allowLogin) throw error;
        if (/closed/i.test(String(error))) throw new Error("[navos-web:closed] 登录前测试窗口已关闭，请保持窗口打开并完成登录。");
        throw new Error("[navos-web:load] 无法打开 Navos 登录页面，请检查执行设备与测试环境的连接。");
      });
      if (allowLogin) {
        await assertWebLoggedIn(page, webLoginTimeout, () => {
          const message = "请在执行设备的测试浏览器中登录 Navos 并选择企业，5 分钟内完成后将继续执行。";
          step(message);
          console.log(`[navos-web:waiting] ${message}`);
        });
      } else {
        if (webRun) step('检查网页登录状态。');
        await assertWebLoggedIn(page, webRun ? 25_000 : undefined);
      }
      if (webRun) await ready(page);
    }
  }

  beforeAll(async () => {
    await launch(true);
    attachWatchers(page);
    console.log(`[模块22] 本轮标记 ${RUN_ID}`);
  }, START_TIMEOUT_MS);

  afterAll(async () => {
    await app?.close();
  }, 60_000);

  function attachWatchers(p: Page): void {
    p.on("pageerror", (error) => pageErrors.push(String(error).slice(0, 200)));
    // 全程记录最近一次余额接口返回（桌面端不刷新页面时，余额接口只在部分操作后调用）
    p.on("response", async (r) => {
      if (!r.url().includes("balancebatch/query/balance")) return;
      try { const v = ((await r.json()) as { data?: { available_balance?: number } }).data?.available_balance; if (typeof v === "number") lastBalance = { value: v, at: Date.now() }; } catch { /* 忽略 */ }
    });
    p.on("response", (response) => {
      if (response.status() >= 500 && !/sentry|collect|log/i.test(response.url())) {
        serverErrors.push(`${response.status()} ${response.url().slice(0, 140)}`);
      }
    });
  }

  // ── 启动与登录态 ─────────────────────────────────────────────
  it(caseTitle("W-001", "P0", "打开首页：已登录、显示账号、输入框可用、无页面脚本错误"), async () => {
    await go(page, "/assistant/home");
    const info = await readUserInfo(page);
    expect(info.hasToken, "localStorage 应有 token").toBe(true);
    expect(info.uidLength, "uid 不应为空").toBeGreaterThan(0);
    const name = (await page.locator("aside.left-sidebar .sidebar-bottom .user-profile").first().innerText()).trim();
    expect(name.length, "左下角应显示账号").toBeGreaterThan(0);
    await waitFor(async () => (await page.locator(".home-input-area .tiptap").count()) > 0, { timeoutMs: 30_000, intervalMs: 300, message: "首页输入框未出现" });
    expect(pageErrors, "首页不应有页面脚本错误").toEqual([]);
  }, CASE_TIMEOUT_MS);

  it(caseTitle("W-002", "P1", "关闭后重新打开（Web 为浏览器、桌面端为客户端），登录态保持"), async () => {
    step(DESKTOP ? "重启测试客户端，检查登录状态" : "重新打开测试浏览器，检查登录状态");
    await app.close();
    await launch();
    attachWatchers(page);
    expect((await readUserInfo(page)).hasToken).toBe(true);
  }, CASE_TIMEOUT_MS);

  // ── 侧边栏每个入口 ────────────────────────────────────────────
  const NAV: Array<{ id: string; name: string; path: RegExp; ready: (p: Page) => Promise<boolean> }> = [
    { id: "W-010", name: "企业工作台", path: /\/assistant\/enterprise-workbench/, ready: async (p) => /企业经营报告|手动更新/.test(await mainText(p)) },
    { id: "W-011", name: "新对话", path: /\/assistant\/home/, ready: async (p) => (await p.locator(".home-input-area .tiptap").count()) > 0 },
    { id: "W-012", name: "资源库", path: /\/assistant\/library/, ready: async (p) => (await p.locator(".library-card, .library-empty, [class*=library-empty]").count()) > 0 || /没有找到匹配的资源|暂无资源/.test(await mainText(p)) },
    { id: "W-013", name: "插件商店", path: /\/assistant\/skill/, ready: async (p) => (await p.locator(".skill-card").count()) > 0 },
    { id: "W-014", name: "定时任务", path: /\/assistant\/task/, ready: async (p) => /创建任务/.test(await mainText(p)) },
    { id: "W-015", name: "数字员工", path: /\/assistant\/bot-store/, ready: async (p) => (await p.locator(".bot-card").count()) > 0 },
    { id: "W-016", name: "创意工作台", path: /\/assistant\/studio/, ready: async (p) => (await mainText(p)).length > 0 },
    { id: "W-017", name: "产品导航", path: /\/assistant\/product-nav/, ready: async (p) => (await p.locator(".product-tab").count()) > 0 },
  ];

  for (const nav of NAV) {
    it(caseTitle(nav.id, "P0", `侧边栏「${nav.name}」：路由正确、内容加载、无登录失效提示、无 5xx 与页面错误`), async () => {
      await go(page, "/assistant/home");
      pageErrors.length = 0;
      serverErrors.length = 0;
      const entry = page.locator("aside.left-sidebar .sidebar-nav .nav-item", { hasText: nav.name }).first();
      // 企业工作台只对企业账号显示，个人账号（如海外 test01 测试账号）跳过
      if (nav.name === "企业工作台" && !(await entry.isVisible().catch(() => false))) {
        console.log(`[${nav.id}] 个人账号无「企业工作台」入口，跳过`);
        markSkipped("当前账号未显示企业工作台入口");
        return;
      }
      step(`点击侧边栏「${nav.name}」，检查加载与错误提示`);
      await entry.click({ timeout: 30_000 });
      await waitFor(() => nav.path.test(page.url()), { timeoutMs: 30_000, intervalMs: 300, message: `未进入 ${nav.name}（${page.url()}）` });
      await waitFor(() => nav.ready(page), { timeoutMs: 60_000, intervalMs: 500, message: `「${nav.name}」内容未加载` });
      await page.waitForTimeout(3000); // 留出首屏异步请求与提示的时间
      const toasts = await visibleTexts(page, ".el-message, .el-notification, [role=alert], [class*=toast]");
      expect(toasts.filter((t) => /登录.*失效|重新登录|未登录/.test(t)), `「${nav.name}」不应提示登录失效`).toEqual([]);
      expect(serverErrors, `「${nav.name}」不应有 5xx 接口`).toEqual([]);
      expect(pageErrors, `「${nav.name}」不应有页面脚本错误`).toEqual([]);
    }, CASE_TIMEOUT_MS);
  }

  // ── 积分 ─────────────────────────────────────────────────────
  it(caseTitle("W-020", "P0", "积分三处一致：头部 = 余额接口 available_balance = 成员与用量/用量与计费"), async () => {
    const captured: number[] = [];
    const onBalance = async (r: PlaywrightResponse): Promise<void> => {
      if (!r.url().includes("balancebatch/query/balance")) return;
      try { const v = ((await r.json()) as { data?: { available_balance?: number } }).data?.available_balance; if (typeof v === "number") captured.push(v); } catch { /* 忽略 */ }
    };
    await go(page, "/assistant/home");
    page.on("response", onBalance);
    try {
      // Web 整页刷新会重新查余额；桌面端不刷新，打开积分面板时会查一次余额
      await refresh(page);
      if (DESKTOP) await page.locator("button.header-credits").first().click();
      const fresh = await waitFor(() => captured.length > 0, { timeoutMs: DESKTOP ? 15_000 : 60_000, intervalMs: 500 }).then(() => true).catch(() => false);
      // 桌面端打开面板不一定重新查余额（有缓存）：取本轮会话里最近一次余额接口返回；此前没有发生扣费，值仍有效
      if (!fresh && DESKTOP && lastBalance) console.log(`[W-020] 未触发新的余额查询，使用 ${Math.round((Date.now() - lastBalance.at) / 1000)} 秒前的接口返回 ${lastBalance.value}`);
      else if (!fresh) throw new Error("未拦截到余额接口响应");
      const api = fresh ? captured[captured.length - 1]! : lastBalance!.value;
      if (!DESKTOP) await page.locator("button.header-credits").first().click();
      const panel = page.locator(".members-usage-panel .personal-credit strong, .credits-billing-panel .credits-card__balance-num").first();
      await panel.waitFor({ state: "visible", timeout: 30_000 });
      expect(parseAmount(await panel.innerText()), "面板余额应等于接口 available_balance").toBe(api);
      await go(page, "/assistant/home");
      const header = await readHeaderCredits(page);
      expect(header, "头部积分应等于接口 available_balance").toBe(api);
    } finally {
      page.off("response", onBalance);
    }
  }, CASE_TIMEOUT_MS);

  it(caseTitle("W-021", "P1", "成员与用量：成员表每行有额度「已用/分配」，变更记录与邀请记录可打开并关闭"), async () => {
    await go(page, "/settings/membersUsage");
    const panel = page.locator(".members-usage-panel").first();
    if (!(await panel.isVisible().catch(() => false))) {
      console.log("[W-021] 非企业账号，无成员与用量，跳过");
      markSkipped("当前账号未显示成员与用量面板");
      return;
    }
    const rows = panel.locator(".table-row");
    expect(await rows.count(), "成员表至少有自己一行").toBeGreaterThan(0);
    for (const row of await rows.all()) {
      const quota = (await row.locator(".allocation-cell").innerText()).replace(/\s+/g, "");
      expect(quota, "额度列应为 已用/分配").toMatch(/^[\d,]+\/[\d,]+$/);
      const [used, total] = quota.split("/").map(parseAmount);
      expect(used, "成员余额不应超过分配额度").toBeLessThanOrEqual(total);
    }
    await panel.locator(".change-history-button").click();
    await waitFor(async () => (await visibleTexts(page, "[role=dialog], .el-dialog, .el-drawer, .el-popper")).some((t) => /变更|记录/.test(t)), { timeoutMs: 15_000, intervalMs: 300, message: "变更记录未打开" });
    await page.keyboard.press("Escape");
    const toggle = panel.locator(".invitation-toggle");
    if ((await toggle.count()) > 0) {
      await toggle.scrollIntoViewIfNeeded();
      await toggle.click({ force: true });
      await page.waitForTimeout(800);
      await toggle.click({ force: true });
    }
  }, CASE_TIMEOUT_MS);

  // ── 首页输入区（不发送） ──────────────────────────────────────
  it(caseTitle("W-022", "P1", "模型列表：一级模型与各厂商子菜单都展示积分倍率，可切换并回显到输入框"), async () => {
    await go(page, "/assistant/home");
    const list = await openModelList(page);
    const top = await list.locator(".model-item-content:visible").allInnerTexts();
    expect(top.filter((t) => /\dX/.test(t)).length, "一级模型应展示倍率").toBeGreaterThan(0);
    const vendors = await list.locator(".model-vendor-name:visible").allInnerTexts();
    expect(vendors.length, "应有厂商分组").toBeGreaterThan(0);
    for (const vendor of vendors) {
      const sub = await findModelMenu(page, vendor.trim());
      expect(await sub.innerText(), `厂商「${vendor}」子菜单应展示模型倍率`).toMatch(/\d+(\.\d+)?X/);
      await page.keyboard.press("Escape");
      await sub.waitFor({ state: "hidden", timeout: 3000 });
    }
    await selectModel(page, MODELS.titan);
    expect(await modelChipText(page)).toContain(MODELS.titan.name);
  }, CASE_TIMEOUT_MS);

  it(caseTitle("W-023", "P1", "「+」菜单包含 上传附件、技能、图片生成、视频生成、数字员工、连接器"), async () => {
    await go(page, "/assistant/home");
    await page.locator(".plus-btn").first().click();
    const menu = (await visibleTexts(page, ".el-popper, [data-reka-popper-content-wrapper], [role=menu]")).join(" | ");
    for (const item of ["上传附件", "技能", "图片生成", "视频生成", "数字员工", "连接器"]) expect(menu, `「+」菜单应有「${item}」`).toContain(item);
    await page.keyboard.press("Escape");
  }, CASE_TIMEOUT_MS);

  it(caseTitle("W-024", "P1", "输入「/」弹出技能列表，选中后输入框出现技能标签，删除后恢复"), async () => {
    await go(page, "/assistant/home");
    const input = page.locator(".home-input-area .tiptap").first();
    await input.click();
    await page.keyboard.type("/");
    const items = page.locator(".skill-mention-menu__item");
    await items.first().waitFor({ state: "visible", timeout: 15_000 });
    expect(await items.count(), "技能列表不应为空").toBeGreaterThan(0);
    const title = (await items.first().locator(".skill-mention-menu__item-title").innerText()).trim();
    // 鼠标点击列表项不会插入（菜单在 mousedown 时先关闭，2026-12 实测），用键盘回车选中第一项
    await page.keyboard.press("Enter");
    await waitFor(async () => (await page.locator(".home-input-area").innerText()).includes(title), { timeoutMs: 10_000, intervalMs: 300, message: `选中「${title}」后输入区未出现技能标签` });
    await clearComposer(page);
    expect((await page.locator(".home-input-area").innerText()).includes(title), "清空后技能标签应移除").toBe(false);
  }, CASE_TIMEOUT_MS);

  it(caseTitle("W-025", "P1", "首页场景标签：切换钻取、子页签恰好一个选中、返回后恢复平铺"), async () => {
    await go(page, "/assistant/home");
    const flat = page.locator(".scene-tab-v2:not(.scene-tab-v2-back)");
    await flat.first().waitFor({ state: "visible", timeout: 30_000 });
    const total = await flat.count();
    const target = flat.nth(1);
    const name = (await target.locator(".scene-tab-v2__label").innerText()).trim();
    await target.click();
    const back = page.locator(".scene-detail-header__back, .scene-tab-v2-back").first();
    await waitFor(async () => (await back.count()) > 0 || ((await target.getAttribute("class")) ?? "").includes("--active"), { timeoutMs: 15_000, intervalMs: 300, message: "点击后既未钻取也未高亮" });
    if ((await back.count()) > 0) {
      expect((await page.locator(".scene-detail-header__label").first().innerText()).trim()).toBe(name);
      expect(await page.locator('.sub-scene-tab[aria-selected="true"]').count()).toBe(1);
      for (const tab of await page.locator(".sub-scene-tab").all()) {
        await tab.click();
        await waitFor(async () => (await tab.getAttribute("aria-selected")) === "true", { timeoutMs: 5000, intervalMs: 200, message: "子页签点击后未选中" });
      }
      await back.click();
      await waitFor(async () => (await flat.filter({ visible: true }).count()) === total, { timeoutMs: 15_000, intervalMs: 300, message: "返回后未恢复平铺" });
    }
  }, CASE_TIMEOUT_MS);

  it(caseTitle("W-026", "P1", "「试试这样问」推荐问点击后只填入输入框、不自动发送"), async () => {
    await go(page, "/assistant/home");
    await checkSuggestedPrompt(page);
    await clearComposer(page);
  }, CASE_TIMEOUT_MS);

  it(caseTitle("W-027", "P2", "精选模板卡片：点击后填入或打开模板，不自动发送"), async () => {
    await go(page, "/assistant/home");
    const card = page.locator(".scene-template-card").first();
    await card.waitFor({ state: "visible", timeout: 30_000 });
    await card.hover();
    await card.locator(".template-use-btn").click();
    await page.waitForTimeout(2500);
    expect(page.url(), "点模板不应直接发起会话").not.toMatch(/\/assistant\/chat\//);
    const filled = (await page.locator(".home-input-area .tiptap").first().innerText().catch(() => "")).trim();
    const dialog = (await visibleTexts(page, "[role=dialog], .el-dialog, .el-drawer, .create-agent-modal, [class*=modal-body]")).join("");
    expect(filled.length + dialog.length, "点「使用模板」后应填入输入框或打开模板详情").toBeGreaterThan(0);
    await page.keyboard.press("Escape");
    await clearComposer(page);
  }, CASE_TIMEOUT_MS);

  it(caseTitle("W-028", "P1", "上传附件：图片出现在输入区，删除后消失（不发送）"), async () => {
    await go(page, "/assistant/home");
    await page.locator(".plus-btn").first().click();
    if (DESKTOP) {
      // 桌面端普通附件走 Electron 原生打开对话框：替换一次 showOpenDialog 的返回值
      await stubNativeOpenDialog(page, [FIXTURE_IMAGE]);
      await page.getByText("上传附件", { exact: true }).first().click();
    } else {
      const chooser = page.waitForEvent("filechooser", { timeout: 15_000 });
      await page.getByText("上传附件", { exact: true }).first().click();
      await (await chooser).setFiles(FIXTURE_IMAGE);
    }
    const item = page.locator(".home-input-area .attachment-grid__item, .home-input-area [class*=attachment] img").first();
    await item.waitFor({ state: "visible", timeout: 60_000 });
    await clearComposer(page);
    await waitFor(async () => (await page.locator(".home-input-area .attachment-grid__item").count()) === 0, { timeoutMs: 15_000, intervalMs: 300, message: "删除后附件仍在" });
  }, CASE_TIMEOUT_MS);

  // ── 发起会话（产生费用） ──────────────────────────────────────
  it(caseTitle("W-030", "P0", `新会话（${MODELS.glmFlash.name}）：回复非空、生成会话与标题、本轮消耗与余额扣减一致`), async () => {
    const r = await startChat(page, { model: MODELS.glmFlash, text: `[${RUN_ID}-A] 请只回复两个字：收到。` });
    sessions.A = r.url;
    await recordReplyModel(page, "A", MODELS.glmFlash.name);
    expect(r.cost, "本轮应显示积分消耗").toBeGreaterThan(0);
    expect(r.balanceDrop, "余额扣减应等于本轮显示的消耗").toBe(r.cost);
  }, PAID_TIMEOUT_MS);

  it(caseTitle("W-031", "P0", `另一会话用 ${MODELS.deepseekFlash.name}；两个会话各自保持自己的模型`), async () => {
    if (guidedRun && !sessions.A) { markSkipped("本轮未取得会话 A，跳过依赖该会话的操作"); return; }
    const r = await startChat(page, { model: MODELS.deepseekFlash, text: `[${RUN_ID}-B] 请只回复两个字：好的。` });
    sessions.B = r.url;
    await recordReplyModel(page, "B", MODELS.deepseekFlash.name);
    expect(r.cost).toBeGreaterThan(0);
    expect(new URL(sessions.B).pathname, "会话 A 和 B 应有不同地址").not.toBe(new URL(sessions.A!).pathname);
    await openHistoryChat(page, historyChat("A"), MODELS.glmFlash.name);
    await openHistoryChat(page, historyChat("B"), MODELS.deepseekFlash.name);
  }, PAID_TIMEOUT_MS);

  it(caseTitle("W-032", "P1", `会话内切换到 ${MODELS.qwenFlash.name} 追问：同一会话新增一轮回复`), async () => {
    if (guidedRun && !sessions.B) { markSkipped("本轮未取得会话 B，跳过依赖该会话的操作"); return; }
    const chat = historyChat("B");
    await openHistoryChat(page, chat);
    const before = await page.locator(".markdown-body").count();
    await selectModel(page, MODELS.qwenFlash);
    if (!await isCurrentChat(page, chat)) throw new Error("选择模型后无法确认仍在会话 B，未发送追问");
    const r = await sendAndWait(page, `[${RUN_ID}-B2] 再只回复两个字：明白。`, before);
    await recordReplyModel(page, "B 追问", MODELS.qwenFlash.name);
    expect(new URL(page.url()).pathname, "追问应留在同一会话").toBe(new URL(sessions.B!).pathname);
    expect(r.cost).toBeGreaterThan(0);
  }, PAID_TIMEOUT_MS);

  it(caseTitle("W-033", "P0", "从插件商店「去使用」技能发起会话：输入框带技能标签，发送后得到回复"), async () => {
    await go(page, "/assistant/skill");
    const card = page.locator(".skill-card").filter({ has: page.locator(".skill-card-use-btn") }).first();
    const skill = (await card.locator(".skill-card-title").first().innerText()).trim();
    await card.locator(".skill-card-use-btn").click();
    await waitFor(async () => /\/assistant\/home/.test(page.url()) && (await page.locator(".home-input-area").innerText()).includes(skill), { timeoutMs: 30_000, intervalMs: 300, message: `「去使用」后输入框未带上技能「${skill}」` });
    const r = await startChat(page, { model: MODELS.titan, text: `[${RUN_ID}-S] 只用一句话介绍你能做什么，不要调用任何工具。`, keepComposer: true });
    sessions.S = r.url;
    expect(r.reply.length).toBeGreaterThan(0);
  }, PAID_TIMEOUT_MS);

  it(caseTitle("W-034", "P0", "从数字员工「去使用」发起会话：输入框切换为该员工，会话归属该员工"), async () => {
    await go(page, "/assistant/bot-store");
    // 启动后本地网关就绪前，招聘市场的聘用状态可能还没刷出来：等到出现「去使用」或 20 秒
    await waitFor(async () => (await page.locator(".grid .bot-card .bot-card__use-btn").count()) > 0, { timeoutMs: 20_000, intervalMs: 1000 }).catch(() => undefined);
    let card = page.locator(".grid .bot-card").filter({ has: page.locator(".bot-card__use-btn") }).first();
    if (!(await card.isVisible().catch(() => false))) {
      if (guidedRun) { markSkipped("无已聘用的数字员工，不自动聘用"); return; }
      // 没有已聘用的员工（桌面端「我的员工」为空时）：先聘用一个，验证聘用后可去使用
      const hire = page.locator(".grid .bot-card:visible").filter({ has: page.locator(".bot-card__add-btn") }).first();
      const hireName = (await hire.locator(".bot-card__name").innerText()).trim();
      await hire.locator(".bot-card__add-btn").click();
      await waitFor(async () => (await visibleTexts(page, ".custom-message-container, .el-message")).some((t) => /已聘用/.test(t)) || (await page.locator(".grid .bot-card").filter({ has: page.locator(".bot-card__use-btn") }).count()) > 0, { timeoutMs: 60_000, intervalMs: 1000, message: `聘用「${hireName}」后没有成功提示` });
      console.log(`[W-034] 无已聘员工，已聘用「${hireName}」`);
      await go(page, "/assistant/bot-store");
      card = page.locator(".grid .bot-card").filter({ has: page.locator(".bot-card__use-btn") }).first();
    }
    const bot = (await card.locator(".bot-card__name").innerText()).trim();
    await card.locator(".bot-card__use-btn").click();
    await waitFor(async () => /\/assistant\/home/.test(page.url()) && (await page.locator(".home-input-area").innerText()).includes(bot), { timeoutMs: 30_000, intervalMs: 300, message: `「去使用」后输入框未切换为「${bot}」` });
    const r = await startChat(page, { model: null, text: `[${RUN_ID}-D] 用一句话介绍你自己，不要调用任何工具。`, keepComposer: true });
    sessions.D = r.url;
    expect(decodeURIComponent(r.url), "数字员工会话的会话键不应是 Navos 主智能体（agent:main）").not.toMatch(/\/chat\/agent:main:/);
    // 复原：切回 Navos，避免后续用例以该员工身份发送
    await go(page, "/assistant/home");
    await useMainAgent(page);
  }, PAID_TIMEOUT_MS);

  it(caseTitle("W-035", "P0", `图片生成（${GEN.image}）：生成完成，会话里出现图片，扣费不超过 对话消耗 + 单张价格`), async () => {
    await go(page, "/assistant/home");
    await enterGenMode(page, "图片生成", GEN.image);
    const r = await startChat(page, { model: null, text: `[${RUN_ID}-I] 一只橘猫坐在窗台上，简笔画风格。`, keepComposer: true, media: "img" });
    sessions.I = r.url;
    expect(r.mediaCount, "会话里应出现生成的图片").toBeGreaterThan(0);
    // 图片按张计费（国内 350、海外 50），1 张；对话消耗另计
    expect(r.balanceDrop, `扣费应为 对话消耗 ${r.cost} + 图片 ${GEN.capImage}`).toBeLessThanOrEqual(r.cost + GEN.capImage);
  }, PAID_TIMEOUT_MS);

  it(caseTitle("W-036", "P0", `视频生成（${GEN.videoLabel}）：生成完成，会话里出现视频，扣费不超过 对话消耗 + 预计`), async () => {
    await go(page, "/assistant/home");
    await enterGenMode(page, "视频生成", GEN.video);
    await setVideoParams(page);
    const cap = (await readEstimate(page)) ?? 521;
    const r = await startChat(page, { model: null, text: `[${RUN_ID}-V] 一只小猫在草地上慢慢走，画面安静，无音乐、无人声。`, keepComposer: true, media: "video" });
    sessions.V = r.url;
    expect(r.mediaCount, "会话里应出现生成的视频").toBeGreaterThan(0);
    // 预扣上限 = 界面预计（Web 无预计时用 Seedance 2.0 480P 5s 的 521）；超出说明一次请求产生了额外的付费生成
    // 「共消耗」已含视频费用，上限用界面预计 + 对话费用余量 100，选错模型或参数时会超出
    expect(r.balanceDrop, `扣费不应超过 预计 ${cap} + 对话余量 100`).toBeLessThanOrEqual(cap + 100);
  }, PAID_TIMEOUT_MS);

  it(caseTitle("W-037", "P0", `图生图（${GEN.image}）：上传 1 张参考图（图片模式只能传图片），生成新图片，扣费不超过 对话消耗 + 单张价格`), async () => {
    await go(page, "/assistant/home");
    await enterGenMode(page, "图片生成", GEN.image);
    if (DESKTOP) expect(await uploadBoxes(page), "图片模式只应有图片上传框").toEqual(["图片"]);
    const accept = await uploadReference(page, "图片1");
    if (!DESKTOP) expect(accept, "图片模式只应接受图片").toMatch(/^image\/\*$/);
    const r = await startChat(page, { model: null, text: `[${RUN_ID}-IR] 参考这张图，改成水彩风格。`, keepComposer: true, media: "img", reference: "图片1" });
    expect(r.mediaCount, "会话里应出现生成的图片").toBeGreaterThan(0);
    expect(r.balanceDrop, `扣费应为 对话消耗 ${r.cost} + 图片 ${GEN.capImage} 以内`).toBeLessThanOrEqual(r.cost + GEN.capImage);
  }, PAID_TIMEOUT_MS);

  it(caseTitle("W-038", "P0", `图生视频（${GEN.videoLabel}）：上传 1 张参考图，生成视频，扣费不超过 对话消耗 + 预计`), async () => {
    await go(page, "/assistant/home");
    await enterGenMode(page, "视频生成", GEN.video);
    await setVideoParams(page);
    await uploadReference(page, "图片1");
    const cap = (await readEstimate(page)) ?? 521;
    const r = await startChat(page, { model: null, text: `[${RUN_ID}-VI] 让图中的小猫慢慢转头，画面安静，无音乐、无人声。`, keepComposer: true, media: "video", reference: "图片1" });
    expect(r.mediaCount, "会话里应出现生成的视频").toBeGreaterThan(0);
    // 「共消耗」已含视频费用，上限用界面预计 + 对话费用余量 100，选错模型或参数时会超出
    expect(r.balanceDrop, `扣费不应超过 预计 ${cap} + 对话余量 100`).toBeLessThanOrEqual(cap + 100);
  }, PAID_TIMEOUT_MS);

  it(caseTitle("W-039", "P0", `视频参考（${GEN.videoLabel}）：上传 1 段 2 秒参考视频，生成视频，扣费不超过 对话消耗 + 预计`), async () => {
    await go(page, "/assistant/home");
    await enterGenMode(page, "视频生成", GEN.video);
    await setVideoParams(page);
    if (DESKTOP) expect(await uploadBoxes(page), "视频模式应有视频上传框").toContain("视频");
    const accept = await uploadReference(page, "视频1");
    if (!DESKTOP) expect(accept, "视频模式应接受视频").toContain("video/");
    const cap = (await readEstimate(page)) ?? 1181;
    const r = await startChat(page, { model: null, text: `[${RUN_ID}-VV] 参考这段视频的运镜，生成一段小猫在草地上走的视频，画面安静，无音乐、无人声。`, keepComposer: true, media: "video", reference: "视频1" });
    expect(r.mediaCount, "会话里应出现生成的视频").toBeGreaterThan(0);
    // 含视频参考的预扣上限 = 界面预计（Web 无预计时用 Seedance 2.0 480P 5s 的 1,181），之后按实际结算退差额
    // 「共消耗」已含视频费用，上限用界面预计 + 对话费用余量 100，选错模型或参数时会超出
    expect(r.balanceDrop, `扣费不应超过 预计 ${cap} + 对话余量 100`).toBeLessThanOrEqual(cap + 100);
  }, PAID_TIMEOUT_MS);

  // ── 会话内操作 ────────────────────────────────────────────────
  it(caseTitle("W-040", "P1", "回复操作：点赞后再次点击可取消；复制后剪贴板为回复正文"), async () => {
    if (guidedRun && !sessions.A) { markSkipped("本轮未取得会话 A，跳过依赖该会话的操作"); return; }
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]).catch(() => undefined); // 桌面端 CDP 上下文不支持授权，Electron 默认允许
    await navigate(page, sessions.A!);
    const usage = page.locator(".chat-tool-usage").last();
    await usage.waitFor({ state: "visible", timeout: 60_000 });
    const bar = usage.locator("xpath=..");
    const like = bar.locator(".flex.gap-8 > div").first();
    const before = await like.innerHTML();
    await like.click();
    await waitFor(async () => (await like.innerHTML()) !== before, { timeoutMs: 10_000, intervalMs: 300, message: "点赞后图标状态未变化" });
    await like.click();
    await waitFor(async () => (await like.innerHTML()) === before, { timeoutMs: 10_000, intervalMs: 300, message: "再次点击后点赞未取消" });
    const copy = bar.locator(":scope > div.cursor-pointer").first();
    await copy.click();
    const reply = (await page.locator(".markdown-body").last().innerText()).trim();
    const clip = await page.evaluate(() => navigator.clipboard.readText());
    expect(clip.trim(), "剪贴板应为回复正文").toBe(reply);
  }, CASE_TIMEOUT_MS);

  it(caseTitle("W-041", "P1", "会话重命名：侧边栏与会话标题同步更新"), async () => {
    if (guidedRun && !sessions.A) { markSkipped("本轮未取得会话 A，跳过依赖该会话的操作"); return; }
    await navigate(page, sessions.A!);
    const row = await sessionRow(page, `${RUN_ID}-A`);
    await openRowMenu(page, row);
    await page.locator(".chat-history-opera-popover").getByText("重命名", { exact: true }).click();
    const newName = `${RUN_ID}-重命名`;
    const editor = page.locator("input.rename-input:visible").first(); // 侧边栏行内编辑
    await editor.waitFor({ state: "visible", timeout: 10_000 });
    await editor.fill(newName);
    await page.keyboard.press("Enter");
    const confirmBtn = page.locator("[role=dialog] button:visible, .el-dialog button:visible", { hasText: /确定|确认|保存/ }).first();
    if (await confirmBtn.isVisible().catch(() => false)) await confirmBtn.click();
    await waitFor(async () => (await page.locator("section.chat-history-section").innerText()).includes(newName), { timeoutMs: 15_000, intervalMs: 300, message: "侧边栏未显示新名称" });
    await waitFor(async () => (await page.locator(".chat-header-bar__title").first().innerText()).includes(newName), { timeoutMs: 15_000, intervalMs: 300, message: "会话标题未同步新名称" });
    await refresh(page);
    await waitFor(async () => (await page.locator("section.chat-history-section").innerText()).includes(newName), { timeoutMs: 30_000, intervalMs: 500, message: "刷新后新名称未保留" });
  }, CASE_TIMEOUT_MS);

  it(caseTitle("W-042", "P0", "会话删除：弹出确认，取消后会话仍在（不点确认）"), async () => {
    if (guidedRun && !sessions.B) { markSkipped("本轮未取得会话 B，跳过依赖该会话的操作"); return; }
    const row = await sessionRow(page, `${RUN_ID}-B`);
    await openRowMenu(page, row);
    await page.locator(".chat-history-opera-popover").getByText("删除", { exact: true }).click();
    const dialog = page.locator(".modal:visible", { hasText: "确定删除对话" }).first();
    await dialog.waitFor({ state: "visible", timeout: 10_000 });
    expect(await dialog.innerText()).toContain("不可恢复");
    await dialog.getByText("取消", { exact: true }).click();
    await page.waitForTimeout(1000);
    expect((await page.locator("section.chat-history-section").innerText()).includes(`${RUN_ID}-B`) || (await sessionRowExists(page, sessions.B!)), "取消后会话应仍在").toBe(true);
  }, CASE_TIMEOUT_MS);

  it(caseTitle("W-043", "P1", "分享会话：弹层展示公开访问与复制链接（不切换公开状态）"), async () => {
    if (guidedRun && !sessions.A) { markSkipped("本轮未取得会话 A，跳过依赖该会话的操作"); return; }
    await navigate(page, sessions.A!);
    await page.locator(".session-share-trigger").first().click();
    let text = "";
    await waitFor(async () => /公开访问/.test((text = (await visibleTexts(page, ".el-popper")).join(" "))), { timeoutMs: 10_000, intervalMs: 300, message: "分享弹层未出现" });
    expect(text).toContain("公开访问");
    expect(text).toContain("复制链接");
    await page.keyboard.press("Escape");
  }, CASE_TIMEOUT_MS);

  it(caseTitle("W-044", "P1", "侧边栏会话搜索：按本轮标记能搜到会话，清空后恢复"), async () => {
    await go(page, "/assistant/home");
    const section = page.locator("section.chat-history-section");
    const beforeRows = await section.locator("div.group").count();
    await page.locator("aside.left-sidebar .history-search-btn").first().click();
    const box = page.locator("input:visible").filter({ hasNot: page.locator("[type=file]") }).last();
    await box.fill(RUN_ID);
    await waitFor(async () => (await visibleTexts(page, "body")).join("").includes(RUN_ID), { timeoutMs: 15_000, intervalMs: 500, message: "搜索结果中没有本轮会话" });
    await box.fill("");
    await page.keyboard.press("Escape");
    expect(await section.locator("div.group").count()).toBeGreaterThanOrEqual(Math.min(beforeRows, 1));
  }, CASE_TIMEOUT_MS);

  it(caseTitle("W-045", "P1", "「新对话」从会话页回到首页，输入框为空、模型选择可用"), async () => {
    if (guidedRun && !sessions.A) { markSkipped("本轮未取得会话 A，跳过依赖该会话的操作"); return; }
    await navigate(page, sessions.A!);
    await page.locator("aside.left-sidebar .sidebar-nav .nav-item", { hasText: "新对话" }).first().click();
    await waitFor(() => /\/assistant\/home/.test(page.url()), { timeoutMs: 15_000, intervalMs: 300, message: "未回到首页" });
    expect((await page.locator(".home-input-area .tiptap").first().innerText()).trim()).toBe("");
    await waitFor(async () => (await modelChipText(page)).length > 0, { timeoutMs: 15_000, intervalMs: 300, message: "首页模型选择未出现" });
  }, CASE_TIMEOUT_MS);

  // ── 插件商店 ──────────────────────────────────────────────────
  it(caseTitle("W-050", "P0", "插件商店搜索：结果都命中关键词，清空后恢复"), async () => {
    await go(page, "/assistant/skill");
    const cards = page.locator(".skill-card");
    await cards.first().waitFor({ state: "visible", timeout: 60_000 });
    const total = await cards.count();
    const keyword = (await page.locator(".skill-card-title").first().innerText()).trim();
    const input = page.locator(".skill-search-input input, input[placeholder*='搜索技能']").first();
    await input.fill(keyword);
    await waitFor(async () => (await cards.count()) <= total && (await cards.count()) > 0, { timeoutMs: 15_000, intervalMs: 300 });
    for (const t of await page.locator(".skill-card").allInnerTexts()) expect(t.toLowerCase()).toContain(keyword.toLowerCase().slice(0, 2));
    await input.fill("");
    await waitFor(async () => (await cards.count()) === total, { timeoutMs: 15_000, intervalMs: 300, message: "清空后未恢复" });
  }, CASE_TIMEOUT_MS);

  it(caseTitle("W-051", "P1", "插件商店分类：每个分类可选中，结果集随分类变化"), async () => {
    await go(page, "/assistant/skill");
    const pills = page.locator(".skill-category-pill");
    await pills.first().waitFor({ state: "visible", timeout: 30_000 });
    const n = await pills.count();
    const seen = new Set<number>();
    for (let i = 0; i < n; i++) {
      // 分类条是横向滚动区，元素一直在动画中，直接触发元素点击
      await pills.nth(i).evaluate((el) => (el as HTMLElement).click());
      await waitFor(async () => ((await pills.nth(i).getAttribute("class")) ?? "").includes("active"), { timeoutMs: 10_000, intervalMs: 200, message: `分类 ${i} 未选中` });
      await page.waitForTimeout(500);
      seen.add(await page.locator(".skill-card").count());
    }
    expect(seen.size, "不同分类的结果数量不应全相同").toBeGreaterThan(1);
  }, CASE_TIMEOUT_MS);

  it(caseTitle("W-052", "P1", "技能详情弹窗展示 name 与 description，可关闭"), async () => {
    await go(page, "/assistant/skill");
    const card = page.locator(".skill-card").first();
    const title = (await card.locator(".skill-card-title").first().innerText()).trim();
    await card.click({ position: { x: 30, y: 30 } });
    const modal = page.locator(".srp-modal").first();
    await modal.waitFor({ state: "visible", timeout: 15_000 });
    await page.waitForTimeout(1000);
    const text = await modal.innerText();
    expect(text, "详情弹窗应有标题").toContain("技能详情");
    expect(text.length, "详情弹窗应有介绍内容").toBeGreaterThan(title.length + 10);
    // Esc 不关闭该弹窗，用右上角关闭按钮（.srp-icon-btn 第一个）
    await modal.locator(".srp-icon-btn").first().click();
    await waitFor(async () => !(await modal.isVisible().catch(() => false)), { timeoutMs: 10_000, intervalMs: 300, message: "详情弹窗未关闭" });
  }, CASE_TIMEOUT_MS);

  it(caseTitle("W-053", "P2", "技能「更多」菜单：每个技能都有「卸载」，至少一个已安装技能有「关联数字员工」（不点）"), async () => {
    await go(page, "/assistant/skill");
    const menus: string[] = [];
    const more = page.locator(".skill-card-more-btn");
    const n = Math.min(await more.count(), 3);
    for (let k = 0; k < n; k++) {
      await more.nth(k).click();
      let text = "";
      await waitFor(async () => /卸载/.test((text = (await visibleTexts(page, ".el-popover")).join(" "))), { timeoutMs: 10_000, intervalMs: 300, message: `第 ${k + 1} 个技能的「更多」菜单未出现` });
      await page.waitForTimeout(800);
      text = (await visibleTexts(page, ".el-popover")).join(" ");
      menus.push(text.replace(/\s+/g, " "));
      await page.keyboard.press("Escape");
      await page.mouse.move(5, 5);
      await page.waitForTimeout(500);
    }
    console.log(`[W-053] ${menus.map((m, k) => `#${k + 1}: ${m}`).join(" ; ")}`);
    for (const m of menus) expect(m, "每个技能的「更多」菜单都应有「卸载」").toContain("卸载");
    expect(menus.some((m) => m.includes("关联数字员工")), "至少一个技能应提供「关联数字员工」").toBe(true);
  }, CASE_TIMEOUT_MS);

  it(caseTitle("W-054", "P1", "「我的技能」与「广场」切换，我的技能至少有已安装技能"), async () => {
    await go(page, "/assistant/skill");
    await page.locator(".skill-tab-item", { hasText: /^我的技能$/ }).first().click();
    await waitFor(async () => ((await page.locator(".skill-tab-item", { hasText: /^我的技能$/ }).first().getAttribute("class")) ?? "").includes("active"), { timeoutMs: 10_000, intervalMs: 200 });
    await page.waitForTimeout(1500);
    expect(await page.locator(".skill-card").count(), "我的技能不应为空").toBeGreaterThan(0);
  }, CASE_TIMEOUT_MS);

  it(caseTitle("W-055", "P1", "连接器：广场与已连接切换，分类可切换"), async () => {
    await go(page, "/assistant/skill");
    await page.locator(".primary-tab-item", { hasText: "连接器" }).click();
    for (const tab of ["已连接", "广场"]) {
      await page.getByText(tab, { exact: true }).first().click();
      await page.waitForTimeout(1200);
    }
    for (const cat of ["消息互联", "媒体", "数据", "全部"]) {
      const el = page.getByText(cat, { exact: true }).first();
      if (await el.isVisible().catch(() => false)) { await el.click(); await page.waitForTimeout(800); }
    }
    expect((await mainText(page)).length).toBeGreaterThan(0);
    expect(pageErrors).toEqual([]);
  }, CASE_TIMEOUT_MS);

  // ── 数字员工 ──────────────────────────────────────────────────
  it(caseTitle("W-060", "P1", "数字员工：分类切换选中态正确，搜索员工名称只留命中项"), async () => {
    await go(page, "/assistant/bot-store");
    const cats = page.locator(".bot-category-btn");
    await cats.first().waitFor({ state: "visible", timeout: 30_000 });
    for (let i = 0; i < (await cats.count()); i++) {
      await cats.nth(i).click();
      await waitFor(async () => ((await cats.nth(i).getAttribute("class")) ?? "").includes("active"), { timeoutMs: 10_000, intervalMs: 200, message: `分类 ${i} 未选中` });
    }
    await cats.first().click();
    // 回到「全部」后等列表数量稳定再取样
    let last = -1;
    await waitFor(async () => { const n = await page.locator(".bot-card:visible").count(); const stable = n === last && n > 1; last = n; return stable; }, { timeoutMs: 15_000, intervalMs: 700, message: "「全部」列表未加载" });
    const name = (await page.locator(".bot-card:visible .bot-card__name").last().innerText()).trim();
    const all = await page.locator(".bot-card:visible").count();
    const box = page.locator("input[placeholder*='搜索员工']");
    await box.fill(name);
    await box.press("Enter"); // 搜索在回车后生效，不是输入即搜
    await page.waitForTimeout(2000);
    const hits = (await page.locator(".bot-card:visible .bot-card__name").allInnerTexts()).map((t) => t.trim());
    expect(hits, `搜索结果应包含「${name}」`).toContain(name);
    expect(hits.length, "搜索后结果应少于全部员工").toBeLessThan(all);
    await box.fill("");
    await box.press("Enter");
  }, CASE_TIMEOUT_MS);

  it(caseTitle("W-061", "P1", "「我的员工」列出 Navos 主智能体与已聘员工，每个都有「去使用」"), async () => {
    // 诊断：记录「我的员工」随时间的变化与相关请求、控制台错误（定位自动化环境下为空的原因）
    const reqs: string[] = [];
    const onReq = (r: { url: () => string; method: () => string }): void => { if (/bot|agent|workspace/i.test(r.url()) && !/\.(png|jpe?g|svg|js|css|woff2?)/.test(r.url())) reqs.push(`${r.method()} ${r.url().replace(/\?.*/, "").slice(-70)}`); };
    const errs: string[] = [];
    const onCon = (m: { type: () => string; text: () => string }): void => { if (m.type() === "error") errs.push(m.text().slice(0, 160)); };
    page.on("request", onReq);
    page.on("console", onCon);
    const t0 = Date.now();
    try {
      for (let round = 0; round < 6; round++) {
        await go(page, "/assistant/bot-store");
        await page.locator(".bot-market-tab", { hasText: "我的员工" }).click();
        await page.waitForTimeout(3000);
        const names = await page.locator(".bot-card:visible .bot-card__name").allInnerTexts();
        console.log(`[W-061] ${Math.round((Date.now() - t0) / 1000)}s 第 ${round + 1} 次：${names.length ? names.join("、") : "空"}`);
        if (names.length) break;
        await page.waitForTimeout(10_000);
      }
    } finally {
      page.off("request", onReq);
      page.off("console", onCon);
      console.log(`[W-061] 相关请求：${[...new Set(reqs)].slice(0, 12).join(" ; ") || "无"}`);
      console.log(`[W-061] 控制台错误：${errs.slice(0, 6).join(" ; ") || "无"}`);
    }
    const text = await mainText(page);
    expect(text).toContain("Navos");
    expect(await page.locator(".bot-card__use-btn:visible, button:visible", { hasText: "去使用" }).count()).toBeGreaterThan(0);
    const names = await page.locator(".bot-card__name:visible").allInnerTexts();
    expect(names.filter((n) => /^[a-z0-9]+(-[a-z0-9]+)+$/.test(n.trim())), "员工名称不应显示为内部 ID").toEqual([]);
  }, CASE_TIMEOUT_MS);

  // 「立即咨询」会直接聘用推荐员工（调用 bot/detail + skill/download_url，2026-12 实测），属于写操作，不点
  it(caseTitle("W-062", "P2", "「创建数字员工」可打开创建弹窗并关闭（不提交）"), async () => {
    for (const label of ["创建数字员工"]) {
      await go(page, "/assistant/bot-store");
      const btn = page.getByRole("button", { name: label }).first();
      await btn.click();
      await page.waitForTimeout(2000);
      const opened = !/\/assistant\/bot-store/.test(page.url()) || (await visibleTexts(page, "[role=dialog], .el-dialog, .el-drawer, .create-agent-modal, [class*=modal-body]")).length > 0 || page.context().pages().length > 1;
      expect(opened, `点击「${label}」应打开弹窗或新页面`).toBe(true);
      await page.locator(".modal-close:visible").first().click().catch(() => undefined);
      await page.keyboard.press("Escape");
      for (const extra of page.context().pages().slice(1)) await extra.close();
    }
  }, CASE_TIMEOUT_MS);

  // 聘用闭环：招聘市场「+」聘用 → 我的员工出现（中文名、可去使用）→ 取消聘用 → 列表移除、市场卡片恢复「+」。
  // 2026-12-09 实测 Web 聘用报「exit status 1」并留下以内部 ID 命名、删不掉的员工（已提开发），
  // 为避免每轮回归都产生残留，默认不跑，修复后设 NAVOS_E2E_HIRE_LOOP=1 打开。
  it(caseTitle("W-063", "P1", "数字员工聘用闭环：聘用 → 我的员工可见并可去使用 → 取消聘用 → 恢复未聘用"), async () => {
    if (process.env.NAVOS_E2E_HIRE_LOOP !== "1") {
      console.log("[W-063] 未开启（NAVOS_E2E_HIRE_LOOP=1），跳过");
      markSkipped("未启用聘用流程");
      return;
    }
    const store = async (): Promise<void> => go(page, "/assistant/bot-store");
    const mine = async (): Promise<string[]> => {
      await store();
      await page.locator(".bot-market-tab", { hasText: "我的员工" }).click();
      await page.waitForTimeout(2500);
      return (await page.locator(".bot-card:visible .bot-card__name").allInnerTexts()).map((t) => t.trim());
    };
    await store();
    const target = page.locator(".grid .bot-card:visible").filter({ has: page.locator(".bot-card__add-btn") }).first();
    const name = (await target.locator(".bot-card__name").innerText()).trim();
    const before = await mine();
    await store();
    await page.locator(".grid .bot-card:visible").filter({ has: page.locator(".bot-card__name", { hasText: new RegExp(`^${escapeRe(name)}$`) }) }).first().locator(".bot-card__add-btn").click();
    await page.waitForTimeout(6000);
    const toasts = await visibleTexts(page, ".custom-message-container, .el-message");
    expect(toasts.filter((t) => /exit status|失败/.test(t)), "聘用不应报错").toEqual([]);
    const after = await mine();
    expect(after, `聘用后「我的员工」应出现「${name}」`).toContain(name);
    expect(after.filter((n) => !before.includes(n) && n !== name), "聘用不应产生以内部 ID 命名的额外员工").toEqual([]);
    const card = page.locator(".bot-card:visible").filter({ has: page.locator(".bot-card__name", { hasText: new RegExp(`^${escapeRe(name)}$`) }) }).first();
    await card.hover();
    await card.locator(".bot-card__more-btn").click();
    await page.getByText("取消聘用", { exact: true }).filter({ visible: true }).first().click();
    const modal = page.locator(".modal:visible").first();
    if (await modal.isVisible().catch(() => false)) await modal.getByText(/^(取消聘用|确定|确认)$/).last().click();
    await page.waitForTimeout(3000);
    expect(await mine(), `取消聘用后「${name}」应从我的员工移除`).not.toContain(name);
  }, CASE_TIMEOUT_MS);

  // ── 定时任务、产品导航、企业工作台 ─────────────────────────────
  it(caseTitle("W-070", "P1", "定时任务：模板分类切换与模板搜索"), async () => {
    await go(page, "/assistant/task");
    await page.getByText("创建任务").first().waitFor({ state: "visible", timeout: 30_000 });
    // 已有任务的账号先显示「我的任务」，模板在「任务模板」页签下
    const tplTab = page.getByText("任务模板", { exact: true }).first();
    if (await tplTab.isVisible().catch(() => false)) {
      expect((await mainText(page)).length, "「我的任务」应列出任务").toBeGreaterThan(0);
      await tplTab.click();
      await page.waitForTimeout(1500);
    }
    for (const tab of ["TikTok投放周报", "竞品监控", "媒体雷达", "全部"]) {
      const el = page.getByText(tab, { exact: true }).first();
      if (await el.isVisible().catch(() => false)) { await el.click(); await page.waitForTimeout(600); }
    }
    const search = page.locator("input[placeholder*='搜索任务模板']").first();
    await search.fill("巡检");
    await page.waitForTimeout(1500);
    expect(await mainText(page)).toContain("巡检");
    await search.fill("");
  }, CASE_TIMEOUT_MS);

  // 「创建任务」是悬停展开的菜单：悬停出现 手动创建 / 通过会话创建；点击是收起/展开切换（2026-12 与开发确认）
  it(caseTitle("W-071", "P1", "「创建任务」悬停展开菜单，「手动创建」「通过会话创建」都能打开对应界面（不保存、不发送）"), async () => {
    for (const entry of ["手动创建", "通过会话创建"]) {
      await go(page, "/assistant/task");
      const btn = page.getByRole("button", { name: "创建任务" }).first();
      await btn.hover();
      const item = page.getByText(entry, { exact: true }).first();
      await item.waitFor({ state: "visible", timeout: 10_000 });
      expect(await page.getByText(entry === "手动创建" ? "通过会话创建" : "手动创建", { exact: true }).first().isVisible(), "菜单应同时有两个入口").toBe(true);
      const urlBefore = page.url();
      const bodyBefore = await page.locator("body").innerText();
      await item.click();
      let opened = false;
      await waitFor(async () => (opened = page.url() !== urlBefore || (await page.locator("body").innerText()) !== bodyBefore), { timeoutMs: 10_000, intervalMs: 500 }).catch(() => undefined);
      expect(opened, `点击「${entry}」应打开创建界面`).toBe(true);
      console.log(`[W-071] ${entry} → ${page.url().split("?")[0].replace(/^.*\/${PREFIX}/, "")}`);
      await page.locator(".modal-close:visible").first().click().catch(() => undefined);
      await page.keyboard.press("Escape");
      if (/\/assistant\/home/.test(page.url())) await clearComposer(page);
    }
  }, CASE_TIMEOUT_MS);

  it(caseTitle("W-072", "P1", "产品导航：分类页签切换选中，搜索产品名称只留命中项"), async () => {
    await go(page, "/assistant/product-nav");
    const tabs = page.locator(".product-tab");
    await tabs.first().waitFor({ state: "visible", timeout: 30_000 });
    for (let i = 0; i < (await tabs.count()); i++) {
      await tabs.nth(i).click();
      await waitFor(async () => ((await tabs.nth(i).getAttribute("class")) ?? "").includes("--active"), { timeoutMs: 5000, intervalMs: 200, message: `页签 ${i} 未选中` });
    }
    await tabs.first().click();
    await page.locator(".product-nav__search-input").fill("TopTou");
    await page.waitForTimeout(1200);
    expect(await mainText(page)).toContain("TopTou");
    expect(await mainText(page)).not.toContain("UniAgency");
    await page.locator(".product-nav__search-input").fill("");
  }, CASE_TIMEOUT_MS);

  it(caseTitle("W-073", "P2", "企业工作台：展示报告或空态，以及「手动更新」按钮（不点击）"), async () => {
    await go(page, "/assistant/home");
    if (!(await page.locator("aside.left-sidebar .sidebar-nav .nav-item", { hasText: "企业工作台" }).first().isVisible().catch(() => false))) {
      console.log("[W-073] 个人账号无「企业工作台」，跳过");
      markSkipped("当前账号未显示企业工作台入口");
      return;
    }
    await go(page, "/assistant/enterprise-workbench");
    await waitFor(async () => /企业经营报告|手动更新/.test(await mainText(page)), { timeoutMs: 30_000, intervalMs: 500 });
    expect(await page.locator("button.btn-update").count()).toBeGreaterThan(0);
  }, CASE_TIMEOUT_MS);

  // ── 设置与用户菜单 ────────────────────────────────────────────
  it(caseTitle("W-080", "P1", "设置每个子页可达且有内容，左上返回离开设置"), async () => {
    await go(page, "/assistant/home");
    await go(page, "/settings");
    const items = page.locator(".settings-nav-item");
    await items.first().waitFor({ state: "visible", timeout: 30_000 });
    const names = (await items.allInnerTexts()).map((t) => t.trim());
    const empty: string[] = [];
    for (const name of names) {
      await page.locator(".settings-nav-item", { hasText: name }).first().click();
      await page.waitForTimeout(1500);
      const body = (await page.locator(".settings-page__main, .settings-page__body").first().innerText().catch(() => "")).trim();
      if (body.length === 0) empty.push(name);
    }
    expect(empty, "以下设置子页没有内容").toEqual([]);
    await page.locator(".settings-page__nav-back").first().click();
    await waitFor(() => !/\/settings/.test(page.url()), { timeoutMs: 15_000, intervalMs: 300, message: "返回后仍在设置页" });
  }, CASE_TIMEOUT_MS);

  it(caseTitle("W-081", "P1", "系统设置语言下拉：有中文与 English，恰好一个选中（只读）"), async () => {
    await go(page, "/settings/system");
    const trigger = page.locator(".settings-select").first();
    await trigger.waitFor({ state: "visible", timeout: 30_000 });
    const current = (await trigger.innerText()).trim();
    await trigger.click();
    const options = page.locator(".settings-select-content .settings-select-item");
    await options.first().waitFor({ state: "visible", timeout: 15_000 });
    const labels = (await options.allInnerTexts()).map((t) => t.trim());
    expect(labels).toContain("中文");
    expect(labels).toContain("English");
    const checked = page.locator('.settings-select-content .settings-select-item[data-state="checked"]');
    expect(await checked.count()).toBe(1);
    expect((await checked.first().innerText()).trim()).toBe(current);
    await page.keyboard.press("Escape");
  }, CASE_TIMEOUT_MS);

  it(caseTitle("W-082", "P2", "素材与产物：AI 明水印、素材合规两项展示说明与开关状态（只读）"), async () => {
    if (GLOBAL) {
      console.log("[W-082] 海外版没有「素材与产物」设置，跳过");
      markSkipped("海外版没有素材与产物设置");
      return;
    }
    await go(page, "/settings/materials");
    const rows = page.locator(".materials-row");
    await rows.first().waitFor({ state: "visible", timeout: 30_000 });
    const texts = await rows.allInnerTexts();
    expect(texts.join(" ")).toContain("AI 生成明水印");
    expect(texts.join(" ")).toContain("素材合规承诺");
  }, CASE_TIMEOUT_MS);

  it(caseTitle("W-083", "P2", "快捷键页列出快捷键"), async () => {
    await go(page, "/settings/shortcuts");
    await page.waitForTimeout(2000);
    const body = (await page.locator(".settings-page__main, .settings-page__body").first().innerText()).trim();
    expect(body.length, "快捷键页应有内容").toBeGreaterThan(0);
  }, CASE_TIMEOUT_MS);

  it(caseTitle("W-084", "P0", "用户菜单：账号与 UID 行、固定项（个性化/意见反馈/设置/退出登录，桌面端另有导出日志），意见反馈可打开并关闭"), async () => {
    await go(page, "/assistant/home");
    await page.locator("aside.left-sidebar .sidebar-bottom .user-profile").first().click();
    const menu = page.locator(".user-menu-content").first();
    await menu.waitFor({ state: "visible", timeout: 15_000 });
    expect((await menu.locator(".header-uid").innerText()).trim()).toMatch(/^UID:\s*\S+/);
    const items = (await menu.locator(".menu-item-row").allInnerTexts()).map((t) => t.split("\n")[0]!.trim());
    // 桌面端多一个「导出日志」（本地能力，Web 没有）
    for (const item of ["个性化", "意见反馈", "设置", "退出登录", ...(DESKTOP ? ["导出日志"] : [])]) expect(items, `用户菜单应有「${item}」`).toContain(item);
    await menu.locator(".menu-item-row", { hasText: "意见反馈" }).click();
    await page.waitForTimeout(1500);
    const opened = (await visibleTexts(page, "[role=dialog], .el-dialog, .el-drawer")).length > 0 || page.context().pages().length > 1;
    expect(opened, "意见反馈应打开弹窗或新页面").toBe(true);
    await page.keyboard.press("Escape");
    for (const extra of page.context().pages().slice(1)) await extra.close();
  }, CASE_TIMEOUT_MS);

  // ── 清理（可选） ──────────────────────────────────────────────
  it(caseTitle("W-099", "P2", "清理：删除本轮创建的 e2e 会话（仅 NAVOS_E2E_CLEANUP=1 时执行）"), async () => {
    if (process.env.NAVOS_E2E_CLEANUP !== "1") {
      console.log(`[W-099] 未开启清理，本轮会话保留：${Object.keys(sessions).join(",")}`);
      markSkipped("本轮未启用会话清理");
      return;
    }
    await go(page, "/assistant/home");
    for (let i = 0; i < 12; i++) {
      const row = page.locator("section.chat-history-section div.group").filter({ hasText: RUN_ID }).first();
      if (!(await row.isVisible().catch(() => false))) break;
      await openRowMenu(page, row);
      await page.locator(".chat-history-opera-popover").getByText("删除", { exact: true }).click();
      const dialog = page.locator(".modal:visible", { hasText: "确定删除对话" }).first();
      await dialog.getByText("删除", { exact: true }).last().click();
      await page.waitForTimeout(1500);
    }
  }, CASE_TIMEOUT_MS);
});

// ───────────────────────────────────────────────────────────────
// 工具函数
// ───────────────────────────────────────────────────────────────

/**
 * 跳转页面。
 * 桌面端不能整页刷新：刷新后页面与本地网关的员工通道断开，「我的员工」会一直为空（2026-12-09 实测，
 * 用户正常点击操作不会刷新）。所以桌面端用应用内路由（history.pushState + popstate）跳转，Web 用 page.goto。
 */
async function navigate(page: Page, url: string): Promise<void> {
  const target = new URL(url, page.url());
  if (DESKTOP) {
    await page.evaluate((href: string) => {
      window.history.pushState({}, "", href);
      window.dispatchEvent(new PopStateEvent("popstate", { state: {} }));
    }, target.pathname + target.search);
    const ok = await waitFor(async () => new URL(page.url()).pathname === target.pathname, { timeoutMs: 10_000, intervalMs: 200 }).then(() => true).catch(() => false);
    // 路由被重定向（如个人账号没有「成员与用量」）时停在跳转后的页面，绝不整页刷新：
    // 一旦刷新，本轮后面所有依赖本地网关的用例都会受影响
    if (!ok) console.log(`[navigate] 应用内路由未到达 ${target.pathname}，当前 ${new URL(page.url()).pathname}`);
    return;
  }
  await page.goto(target.href, { waitUntil: "domcontentloaded", timeout: 90_000 });
}

/** 重新加载当前页：Web 整页刷新；桌面端离开再回来（重新挂载页面、重新拉数据），避免断开本地网关通道 */
async function refresh(page: Page): Promise<void> {
  if (!DESKTOP) {
    await page.reload({ waitUntil: "domcontentloaded", timeout: 90_000 });
    return;
  }
  const here = page.url();
  const away = /\/assistant\/home/.test(here) ? `/${PREFIX}/assistant/library` : `/${PREFIX}/assistant/home`;
  await navigate(page, away);
  await page.waitForTimeout(1500);
  await navigate(page, here);
}

async function go(page: Page, path: string): Promise<void> {
  step(`打开 ${path}`);
  const origin = new URL(page.url()).origin;
  await navigate(page, `${origin}/${PREFIX}${path}`);
  await page.waitForFunction(() => document.body.innerText.trim().length > 0, undefined, { timeout: 90_000 });
  await page.waitForTimeout(1500);
}

async function mainText(page: Page): Promise<string> {
  return (await page.locator(".subapp-container, main").first().innerText().catch(() => "")).trim();
}

async function visibleTexts(page: Page, selector: string): Promise<string[]> {
  return page.evaluate((sel: string) => Array.from(document.querySelectorAll(sel))
    .filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; })
    .map((e) => (e as HTMLElement).innerText.trim()).filter(Boolean), selector);
}

function parseAmount(text: string): number {
  return Number(text.replace(/[^\d.-]/g, ""));
}

async function readUserInfo(page: Page): Promise<{ hasToken: boolean; uidLength: number }> {
  return page.evaluate((key: string) => {
    try {
      const d = (JSON.parse(localStorage.getItem(key) ?? "null") as { DATA?: { token?: string; uid?: string } } | null)?.DATA;
      return { hasToken: !!d?.token, uidLength: d?.uid?.length ?? 0 };
    } catch { return { hasToken: false, uidLength: 0 }; }
  }, USER_INFO_KEY);
}

async function readHeaderCredits(page: Page): Promise<number> {
  const value = page.locator(".header-credits__value").first();
  await value.waitFor({ state: "visible", timeout: 60_000 });
  await waitFor(async () => /^\d[\d,]*$/.test((await value.innerText()).trim()), { timeoutMs: 30_000, intervalMs: 200, message: "头部积分未显示为数字" });
  return parseAmount(await value.innerText());
}

/** 反复刷新读取头部积分，直到间隔 30 秒的两次读数相同（最多约 4 分钟） */
/** enterGenMode 取的余额基准，供随后的 sendAndWait 使用 */
let genBaseline: number | null = null;

async function settledCredits(page: Page): Promise<number> {
  let last = await readHeaderCredits(page);
  for (let i = 0; i < 8; i++) {
    await page.waitForTimeout(30_000);
    await refresh(page);
    const now = await readHeaderCredits(page);
    if (now === last) return now;
    last = now;
  }
  return last;
}

const MODEL_CHIP = ".model-chip:visible";

function normalizeModelLabel(label: string): string {
  return label.replace(/[\u200b-\u200d\ufeff]/g, "").replace(/\s+/g, " ").trim();
}

async function modelChipText(page: Page): Promise<string> {
  // 切换时模型入口可能重建。只接受唯一的可见回显，不从弹出菜单、消息或其他按钮猜测。
  let labels = await page.locator(MODEL_CHIP).allInnerTexts();
  if (!labels.length) {
    labels = await page.locator(".home-input-area:visible, .chat-input-area:visible")
      .getByRole("button", { name: /^(?:选择模型|切换模型|Select model|Switch model)$/i })
      .filter({ visible: true }).allInnerTexts();
  }
  return labels.length === 1 ? normalizeModelLabel(labels[0]) : "";
}

export function matchesModelLabel(label: string, modelName: string): boolean {
  const text = normalizeModelLabel(label);
  if (!modelName || !text.startsWith(modelName)) return false;
  // 型号必须完整匹配，只有明确的思考强度可紧贴型号或另起一行。不能吞掉 Plus 或版本编号。
  const level = text.slice(modelName.length).trim();
  return !level || /^(?:最高|极高|很高|高|中|低|关闭|Maximum|Highest|Very high|High|Medium|Low|Off)$/.test(level);
}

// 回复后的输入框只代表此刻的界面状态，不能据此推断后端调用了哪个模型。
async function recordReplyModel(page: Page, session: string, expected: string): Promise<void> {
  const label = await modelChipText(page).catch(() => "");
  const status = !label ? "未读到唯一模型" : matchesModelLabel(label, expected) ? "一致" : "不一致";
  const detail = `会话 ${session} 回复后：发送前「${expected}」，当前回显「${label || "未知"}」（${status}）`;
  step(detail);
  if (!guidedRun) console.log(detail);
}

async function waitForModelChip(page: Page, name: string, context: string, timeoutMs = 10_000): Promise<void> {
  let observed = "";
  await waitFor(async () => {
    observed = await modelChipText(page);
    return matchesModelLabel(observed, name);
  }, {
    timeoutMs,
    intervalMs: 300,
    // waitFor 只在超时时取 message，不能在首次轮询前把空值写死。
    get message() {
      return `${context}未确认模型 ${name}，${observed ? `最后回显为「${observed}」` : "未读到唯一可见的模型标签"}`;
    },
  });
  step(`${context}已确认模型「${observed}」`);
}

const MODEL_LIST = ".model-dropdown-content:visible .model-list-scroll-area:visible";
const MODEL_THINKING = ".model-thinking-content:visible";
const MODEL_SUBMENU = ".model-submenu-content:visible";

async function openModelList(page: Page): Promise<Locator> {
  const chip = page.locator(MODEL_CHIP).first();
  const thinking = page.locator(MODEL_THINKING).first();
  const list = page.locator(MODEL_LIST).first();
  const loading = page.getByText(/引擎加载中|engine loading/i);

  const isEngineLoading = async (): Promise<boolean> => {
    for (const candidate of await loading.all()) {
      if (await candidate.isVisible().catch(() => false)) return true;
    }
    return false;
  };
  const waitForEngineReady = async (): Promise<void> => {
    await waitFor(async () => !(await isEngineLoading()), {
      timeoutMs: 60_000,
      intervalMs: 200,
      message: "模型引擎在 60 秒内仍未加载完成，模型列表无法打开",
    });
  };

  await chip.waitFor({ state: "visible", timeout: 60_000 });
  // 新启动的 Navos 可能先显示「引擎加载中」，这时模型入口点击不会打开菜单。
  await waitForEngineReady();

  for (let attempt = 0; attempt < 2; attempt++) {
    if (await list.isVisible()) return list;
    // 从厂商菜单退回思考强度面板时，直接从面板进入，避免点入口把它关掉。
    if (!(await thinking.isVisible())) await chip.click({ timeout: 5000 });
    await waitFor(async () =>
      (await list.isVisible().catch(() => false)) ||
      (await thinking.isVisible().catch(() => false)) ||
      (await isEngineLoading()),
    {
      timeoutMs: 15_000,
      intervalMs: 100,
      message: "点击模型入口后没有打开模型菜单，也没有显示引擎加载状态",
    });

    if (await isEngineLoading()) {
      await waitForEngineReady();
      continue; // 加载期间的点击可能被忽略；加载完成后重新打开入口
    }

    if (await list.isVisible()) return list;
    if (await thinking.isVisible()) {
      // 思考强度面板第二行是当前模型名（带 >），点它进入模型列表
      const name = ((await thinking.innerText({ timeout: 2000 })).split("\n").map((s) => s.trim()).filter(Boolean)[1] ?? "").replace(/[>›]$/, "").trim();
      if (!name) throw new Error("思考强度面板未显示当前模型，无法进入模型列表");
      await thinking.getByText(name, { exact: false }).first().click({ timeout: 3000 });
    }

    await waitFor(async () =>
      (await list.isVisible().catch(() => false)) || (await isEngineLoading()),
    {
      timeoutMs: 15_000,
      intervalMs: 100,
      message: "模型菜单已打开，但模型列表未出现",
    });
    if (await list.isVisible()) return list;
    await waitForEngineReady();
  }

  throw new Error("模型引擎已就绪，但重试打开后模型列表仍未显示");
}

function exactMenuText(name: string): RegExp {
  return new RegExp(`^\\s*${name.trim().split(/\s+/).map(escapeRe).join("\\s+")}\\s*$`);
}

async function modelMenuState(page: Page): Promise<string> {
  const panels = await page.locator(`${MODEL_THINKING}, ${MODEL_LIST}, ${MODEL_SUBMENU}`).evaluateAll((els) =>
    els.map((el) => el.matches(".model-thinking-content") ? "思考强度" : el.matches(".model-submenu-content") ? "子菜单" : "一级列表"));
  const names = await page.locator(`${MODEL_LIST} .model-vendor-name:visible, ${MODEL_LIST} .model-item-name:visible, ${MODEL_SUBMENU} .model-item-name:visible`).allInnerTexts();
  return `面板=${panels.join("、") || "已关闭"}，可见厂商和模型=${names.slice(0, 30).map((s) => s.trim().slice(0, 60)).join("、") || "无"}`;
}

async function expandVendor(list: Locator, vendor: string, menu: Locator, retry: boolean): Promise<void> {
  const vendorName = list.page().locator(".model-vendor-name:visible", { hasText: exactMenuText(vendor) });
  const label = list.locator(vendorName).first();
  // offsetTop 可能相对另一层定位容器。按实际视口差值只滚动模型列表。
  await label.evaluate((el) => {
    const area = el.closest(".model-list-scroll-area")!;
    const row = (el.closest(".model-vendor-trigger") ?? el).getBoundingClientRect();
    area.scrollTop += row.top + row.height / 2 - area.getBoundingClientRect().top - area.clientHeight / 2;
  }, undefined, { timeout: 3000 });
  const row = list.locator(".model-vendor-trigger:visible").filter({ has: vendorName }).first();
  const trigger = await row.isVisible() ? row : label;
  if (retry && !(await menu.isVisible())) {
    // 移动鼠标会收起列表的客户端，直接激活厂商行。仅支持悬停的版本继续正常 hover。
    await trigger.evaluate((el) => (el as HTMLElement).click(), undefined, { timeout: 2000 });
    if (await menu.waitFor({ state: "visible", timeout: 600 }).then(() => true, () => false)) return;
  }
  // hover 检查布局稳定和鼠标命中，避免窗口缩放、弹层动画或遮挡导致悬停落空。
  await trigger.hover({ timeout: 2500 });
}

// 仅重试打开和定位。模型点击、发送和扣费都在重试范围之外。
async function findModelMenu(page: Page, vendor: string | null, name?: string): Promise<Locator> {
  for (const attempt of [1, 2]) {
    const list = await openModelList(page);
    const menu = vendor ? page.locator(MODEL_SUBMENU).first() : list;
    const items = menu.locator(".model-item-name:visible", { hasText: name ? exactMenuText(name) : undefined });
    let phase = vendor ? "展开厂商子菜单" : "查找一级模型";
    try {
      if (vendor) await expandVendor(list, vendor, menu, attempt === 2);
      await waitFor(async () => {
        if (await items.first().isVisible()) return true;
        if (!(await list.isVisible())) throw new Error("模型列表已收起");
        if (vendor && await menu.isVisible()) phase = "查找子菜单模型";
        return false;
      }, { timeoutMs: 5000, intervalMs: 100, message: "未等到目标菜单项" });
      return name ? items.first() : menu;
    } catch (error) {
      if (page.isClosed()) throw error;
      const reason = error instanceof Error ? error.message.split("\n")[0] : String(error);
      const detail = `${phase}失败（${vendor ?? "一级"} / ${name ?? "倍率"}，第 ${attempt} 次）：${reason}。${await modelMenuState(page)}`;
      step(detail);
      if (attempt === 2) throw new Error(detail);
      console.warn(`[模块22] ${detail}，重新定位菜单`);
    }
  }
  throw new Error("模型菜单定位失败");
}

export async function selectModel(page: Page, model: { name: string; vendor: string | null }): Promise<void> {
  const item = await findModelMenu(page, model.vendor, model.name);
  // 鼠标从厂商移到子菜单会经过其它分组导致子菜单切换，直接触发菜单项点击
  await item.evaluate((el) => ((el.closest(".model-menu-item") ?? el.closest(".model-item-content") ?? el) as HTMLElement).click(), undefined, { timeout: 2000 });
  await page.keyboard.press("Escape").catch(() => undefined);
  await waitForModelChip(page, model.name, "选择后");
}

function escapeRe(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export async function checkSuggestedPrompt(page: Page) {
  const input = page.locator(".home-input-area:visible .tiptap:visible");
  const prompt = page.locator(".scene-prompt-row:visible, .scene-prompt-text:visible").first();
  await prompt.waitFor({ state: "visible", timeout: 30_000 });
  await input.waitFor({ state: "visible", timeout: 30_000 });
  await page.getByText(/引擎加载中|engine loading/i).filter({ visible: true }).first().waitFor({ state: "hidden", timeout: 60_000 });
  if ((await input.innerText()).trim()) await clearComposer(page);
  expect((await input.innerText()).trim(), "推荐问点击前应为空").toBe("");
  const text = (await prompt.innerText()).trim();
  await prompt.click();
  // 保留原来的自动发送观察窗口。慢设备等待本次回填，不重复点击。
  await page.waitForTimeout(2000);
  await waitFor(async () => {
    expect(page.url(), "点推荐问不应直接发起会话").toMatch(/\/assistant\/home/);
    return await input.isVisible() && (await input.innerText()).trim().length > 0;
  }, { timeoutMs: 15_000, intervalMs: 250, message: '点「' + text + '」后输入框应被填入内容' });
}

async function clearComposer(page: Page): Promise<void> {
  const area = page.locator(".home-input-area:visible").first();
  for (let i = 0; i < 20; i++) {
    const item = area.locator(".attachment-grid__item").first();
    if ((await item.count()) === 0) break;
    await item.hover();
    await item.locator(".attachment-grid__del").click({ force: true });
    await page.waitForTimeout(300);
  }
  const input = area.locator(".tiptap").first();
  if (await input.isVisible().catch(() => false)) {
    await input.click();
    await page.keyboard.press("ControlOrMeta+A");
    await page.keyboard.press("Backspace");
    await page.keyboard.press("Backspace");
  }
}

/** 把输入框的智能体切回 Navos 主智能体（数字员工用例会把它切到员工，且不会自动切回） */
async function useMainAgent(page: Page): Promise<void> {
  const current = (await page.locator(".home-input-area .trigger-name").first().innerText().catch(() => "")).trim();
  if (current === "Navos" || current === "") return;
  await go(page, "/assistant/bot-store");
  await page.locator(".bot-market-tab", { hasText: "我的员工" }).click();
  const card = page.locator(".bot-card:visible").filter({ has: page.locator(".bot-card__name", { hasText: /^Navos$/ }) }).first();
  await card.waitFor({ state: "visible", timeout: 30_000 });
  await card.locator(".bot-card__use-btn").click();
  await waitFor(async () => (await page.locator(".home-input-area .trigger-name").first().innerText().catch(() => "")).trim() === "Navos", { timeoutMs: 20_000, intervalMs: 500, message: `未能切回 Navos 主智能体（当前 ${current}）` });
  console.log(`[智能体] 已从「${current}」切回 Navos`);
}

export async function enterGenMode(page: Page, mode: "图片生成" | "视频生成", model: string): Promise<void> {
  // 余额基准必须在进入生成模式之前取：取基准时会刷新页面，刷新会清空输入框、退出生成模式，
  // 消息就变成普通对话，智能体改走「调用工具」路径并自选模型（2026-12-10 实测多扣约 1,300 积分）
  step(`准备${mode}，等待基准余额稳定，再选择 ${model}`);
  genBaseline = await settledCredits(page);
  await useMainAgent(page);
  const area = page.locator(".home-input-area").first();
  // 已在别的生成模式时先退出
  const chip = area.locator(".gen-chip__close").first();
  if (await chip.isVisible().catch(() => false)) { await chip.click(); await page.waitForTimeout(600); }
  await page.locator(".plus-btn").first().click();
  await page.getByText(mode, { exact: true }).first().click();
  await waitFor(async () => (await area.innerText()).includes(mode), { timeoutMs: 10_000, intervalMs: 300, message: `未进入${mode}` });
  const trigger = area.locator(".gms-trigger").first();
  const label = area.locator(".gms-trigger__label").first();
  const currentModel = (await label.isVisible().catch(() => false))
    ? (await label.innerText()).trim()
    : ((await area.innerText()).split("\n").map((t) => t.trim()).filter(Boolean)[(await area.innerText()).split("\n").map((t) => t.trim()).filter(Boolean).indexOf(mode) + 1] ?? "");
  if (currentModel !== model) {
    if (await trigger.isVisible().catch(() => false)) await trigger.click();
    else await area.getByText(currentModel, { exact: true }).last().click();
    const pop = page.locator(".gms-popover:visible").first();
    await pop.waitFor({ state: "visible", timeout: 10_000 });
    const target = pop.getByText(model, { exact: true }).first();
    // 列表先显示「正在加载模型...」，等模型出现
    await target.waitFor({ state: "visible", timeout: 30_000 }).catch(() => undefined);
    if (!(await target.isVisible().catch(() => false))) throw new Error(`模型列表里没有「${model}」：${(await pop.innerText()).replace(/\s+/g, " ").slice(0, 200)}`);
    await target.click();
  }
  await waitFor(async () => (await area.innerText()).includes(model), { timeoutMs: 10_000, intervalMs: 300, message: `未切换到 ${model}` });
}

type Reference = "图片1" | "视频1";

// 只把真实引用节点与附件栏配对。正文里手写的“图片1”、旧草稿或重复提示词都不能充当引用。
async function matchesDraft(area: Locator, text: string, reference?: Reference) {
  return area.evaluate((root, expected) => {
    const editor = root.querySelector<HTMLElement>(".tiptap");
    if (!editor) return false;
    const items = root.querySelectorAll(".attachment-grid__item");
    const labels = root.querySelectorAll(".attachment-grid__reference-name");
    const chips = editor.querySelectorAll(".chip__attach-name");
    const count = expected.reference ? 1 : 0;
    if (items.length !== count || labels.length !== count || chips.length !== count) return false;
    const clean = (s: string) => s.replace(/^[\s\u200b\ufeff]+|[\s\u200b\ufeff]+$/g, "");
    if (!expected.reference) return clean(editor.innerText) === expected.text;
    const chip = chips[0]!, label = labels[0]!;
    if (!items[0]!.contains(label) || ![chip, label].every(el =>
      el.getClientRects().length && clean(el.textContent ?? "") === expected.reference)) return false;
    const range = document.createRange();
    range.selectNodeContents(editor);
    range.setEndBefore(chip);
    if (clean(range.toString())) return false;
    range.selectNodeContents(editor);
    range.setStartAfter(chip);
    return clean(range.toString()) === expected.text;
  }, { text, reference });
}

export async function uploadReference(page: Page, reference: Reference, timeoutMs = 60_000) {
  const area = page.locator(".home-input-area:visible");
  await area.locator(".tiptap:visible").waitFor({ state: "visible", timeout: timeoutMs });
  // 进入本轮生成模式之后再清空。不能在上传之后清空，否则引用也会被删掉。
  if (!await matchesDraft(area, "")) await clearComposer(page);
  await waitFor(() => matchesDraft(area, ""), {
    timeoutMs: Math.min(timeoutMs, 5000), intervalMs: 150, message: "旧草稿或附件未清空，未发送",
  });
  const accept = await uploadRef(page, reference === "图片1" ? FIXTURE_REAL_IMAGE : FIXTURE_VIDEO);
  await waitFor(() => matchesDraft(area, "", reference), {
    timeoutMs, intervalMs: 200, message: "参考素材与输入框引用不一致，未发送",
  });
  step("已核对参考素材和输入框引用 " + reference);
  return accept;
}

/** 生成模式下上传参考素材：首个文件走「上传参考内容」(.kfbox__btn)，之后走附件区的「+」；返回文件选择器的 accept */
async function uploadRef(page: Page, file: string): Promise<string> {
  const area = page.locator(".home-input-area:visible");
  const before = await area.locator(".attachment-grid__item").count();
  const chooser = page.waitForEvent("filechooser", { timeout: 15_000 });
  const first = area.locator(".kfbox__btn:visible").first();
  if (DESKTOP) {
    // 桌面端按素材类型分框：图片 / 视频 / 音频
    const kind = /\.(mp4|mov)$/i.test(file) ? "视频" : /\.(mp3|wav)$/i.test(file) ? "音频" : "图片";
    await area.locator(`.attachment-grid__add[aria-label="${kind}"]`).first().click();
  } else if (await first.isVisible().catch(() => false)) await first.click();
  else await area.locator(".attachment-grid__add").first().click();
  const c = await chooser;
  const accept = (await c.element().getAttribute("accept")) ?? "";
  await c.setFiles(file);
  await waitFor(async () => (await area.locator(".attachment-grid__item").count()) > before, { timeoutMs: 60_000, intervalMs: 500, message: `上传 ${file.split("/").pop()} 后输入区未出现缩略图` });
  const toasts = await visibleTexts(page, ".custom-message-container, .el-message");
  expect(toasts.filter((t) => /失败|不支持|超出|过大/.test(t)), "上传不应报错").toEqual([]);
  return accept;
}

/** 新版有标签，旧版只显示值。按完整参数匹配，不能用输入区其他位置的文字证明选中。 */
function videoValue(option: string) {
  return escapeRe(option).replace(/p$/i, "\\s*p").replace(/秒$/, "\\s*(?:秒|s)");
}

function videoTrigger(page: Page, label: string, option?: string): Locator {
  const value = option ? videoValue(option)
    : label === "分辨率" ? "\\d+\\s*p" : label === "时长" ? "\\d+\\s*(?:秒|s)" : "开启|关闭";
  const prefix = `(?:${escapeRe(label)}\\s*[:：]?\\s*)${label === "音频" ? "" : "?"}`;
  const pattern = new RegExp(`^\\s*${prefix}(?:${value})\\s*$`, "i");
  return page.locator(".home-input-area:visible .gps-trigger:visible").filter({ hasText: pattern });
}

export async function verifyVideoParam(page: Page, label: string, option: string, timeoutMs: number) {
  await waitFor(async () => (await videoTrigger(page, label).count()) === 1 &&
    (await videoTrigger(page, label, option).count()) === 1, {
    intervalMs: 150, timeoutMs, message: `「${label}」未唯一确认选中 ${option}，停止发送`,
  });
}

export async function setVideoParams(page: Page, params = GEN.videoParams, timeoutMs = 10_000): Promise<void> {
  for (const [label, option] of params) {
    const trigger = videoTrigger(page, label);
    await waitFor(async () => (await trigger.count()) === 1, {
      intervalMs: 150, timeoutMs, message: `未找到唯一可见的「${label}」参数，停止发送`,
    });
    if (await videoTrigger(page, label, option).count() === 1) continue;
    await trigger.click({ timeout: timeoutMs });
    // Element Plus 可把弹层挂到 body。优先使用触发器关联的弹层，否则限定到同名参数面板或唯一的旧版菜单。
    const id = await trigger.getAttribute("aria-controls") || await trigger.getAttribute("aria-describedby");
    const popovers = page.locator(".gps-popover:visible, .el-popover:visible");
    const panels = page.locator(".gps-popover:visible");
    const named = panels.filter({ hasText: new RegExp(`^\\s*${escapeRe(label)}`) });
    const scope = id && /^[\w-]+$/.test(id) ? page.locator(`[id="${id}"]:visible`) : null;
    const exact = new RegExp(`^\\s*${videoValue(option)}\\s*$`, "i");
    let target: Locator | undefined;
    await waitFor(async () => {
      const menu = scope ?? (await panels.count() ? named : popovers);
      if (await menu.count() !== 1) return false;
      const labels = menu.locator(".gps-item__label:visible");
      target = await labels.count() ? labels.filter({ hasText: exact }) : menu.getByText(exact).and(page.locator(":visible"));
      return await target.count() === 1;
    }, { intervalMs: 150, timeoutMs, message: `「${label}」菜单中未找到唯一的 ${option}，停止发送` });
    await target!.click({ timeout: timeoutMs });
    await verifyVideoParam(page, label, option, timeoutMs);
  }
}

/** Web 和桌面端都优先取当前输入区的预估值，等上传后重新计价。 */
export async function readEstimate(page: Page): Promise<number | null> {
  let value: number | null = null;
  await waitFor(async () => {
    const m = (await page.locator(".home-input-area:visible").innerText()).match(/预计\s*([\d,]+)\s*积分/);
    const next = m ? parseAmount(m[1]!) : null;
    const stable = next !== null && next > 0 && next === value;
    value = next;
    return stable;
  }, { timeoutMs: 20_000, intervalMs: 500 }).catch(() => { value = null; });
  console.log(`[预计] ${value ?? "未显示"}`);
  return value;
}

/** 桌面端生成模式下可见的上传框（图片 / 视频 / 音频） */
async function uploadBoxes(page: Page): Promise<string[]> {
  return page.locator(".home-input-area .attachment-grid__add:visible").evaluateAll((els) => els.map((e) => e.getAttribute("aria-label") ?? ""));
}

/** 桌面端普通附件走 Electron 原生对话框：只替换下一次 showOpenDialog 的返回值 */
async function stubNativeOpenDialog(page: Page, files: string[]): Promise<void> {
  await page.evaluate((paths: string[]) => {
    const api = (window as unknown as { electronAPI?: { dialog?: { showOpenDialog?: (...a: unknown[]) => Promise<unknown> } } }).electronAPI;
    if (!api?.dialog?.showOpenDialog) throw new Error("页面没有 electronAPI.dialog.showOpenDialog");
    const original = api.dialog.showOpenDialog;
    api.dialog.showOpenDialog = async () => { api.dialog!.showOpenDialog = original; return { canceled: false, filePaths: paths }; };
  }, files);
}

interface ChatResult { url: string; reply: string; cost: number; balanceDrop: number; mediaCount: number }

/** 在首页发起一个新会话（可选先切模型），等本轮结束，返回会话 URL、回复、本轮消耗与余额扣减 */
async function startChat(
  page: Page,
  opts: { model: { name: string; vendor: string | null } | null; text: string; keepComposer?: boolean; media?: "img" | "video"; reference?: Reference },
): Promise<ChatResult> {
  if (!/\/assistant\/home/.test(page.url())) await go(page, "/assistant/home");
  if (!opts.keepComposer) await clearComposer(page);
  if (opts.model) { step(`选择模型 ${opts.model.name}`); await selectModel(page, opts.model); }
  const r = await sendAndWait(page, opts.text, 0, opts.media, opts.reference);
  return r;
}

// 上传、估价和编辑器更新都可能暂时禁用发送。只等可操作状态，不用回车试发。
async function readyMediaSend(area: Locator, timeoutMs: number): Promise<Locator> {
  const send = area.locator('.send-btn, button.send-button, [data-testid="chat-send"]').filter({ visible: true });
  let reason = "未找到发送按钮";
  await waitFor(async () => {
    const count = await send.count();
    if (count !== 1) {
      reason = count ? "存在多个发送按钮" : "未找到发送按钮";
      return false;
    }
    reason = "发送按钮仍不可用，请检查素材、预计积分和页面提示";
    return canSend(send);
  }, { timeoutMs, intervalMs: 200, get message() { return reason + "，未发送"; } });
  // 先验证命中、遮挡和动画，不在未能操作时写入待核实标记。
  await send.click({ trial: true, timeout: Math.min(timeoutMs, 3000) }).catch(() => {
    throw new Error("发送按钮被遮挡或尚未稳定，未发送");
  });
  return send;
}

// Navos 的非原生按钮有时只通过 send-btn--disabled 表达禁用状态。
async function canSend(send: Locator) {
  return await send.isEnabled() && send.evaluate((el) =>
    !el.matches('[disabled], [aria-disabled="true"], [aria-busy="true"]') &&
    !/(?:^|[\s_-])(?:disabled|loading)(?:$|[\s_-])/.test(el.className) &&
    getComputedStyle(el).pointerEvents !== "none");
}

export async function submitChat(page: Page, text: string, media?: "img" | "video", timeoutMs = 60_000, reference?: Reference) {
  const area = page.locator(".home-input-area:visible");
  const input = media ? area.locator(".tiptap:visible") : page.locator(".tiptap:visible").first();
  if (reference) {
    if (!media || !await matchesDraft(area, "", reference)) throw new Error("参考素材与输入框引用不一致，未发送");
    // Tiptap 中间可能是附件组件。把光标移到文末，避免点击组件或插入到旧文本中间。
    await input.evaluate(el => {
      (el as HTMLElement).focus();
      const range = document.createRange();
      range.selectNodeContents(el);
      range.collapse(false);
      const selection = window.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
    });
  } else await input.click();
  let send: Locator | undefined;
  if (media) {
    await page.keyboard.insertText(text);
    step("已填写生成提示词，等待发送按钮可用");
    send = await readyMediaSend(area, timeoutMs);
    // 等待期间页面可能重绘或退出生成模式。不能改作普通对话发送。
    const mode = media === "video" ? "视频生成" : "图片生成";
    const model = media === "video" ? GEN.video : GEN.image;
    if (!await area.getByText(mode, { exact: true }).filter({ visible: true }).count() ||
        await area.getByText(model, { exact: true }).filter({ visible: true }).count() !== 1) {
      throw new Error("生成模式或模型已改变，未发送");
    }
    if (media === "video") {
      for (const [label, option] of GEN.videoParams) await verifyVideoParam(page, label, option, Math.min(3000, timeoutMs));
    }
    if (!await matchesDraft(area, text, reference)) throw new Error("生成提示词与本轮不一致，未发送");
    if (await send.count() !== 1 || !await canSend(send)) throw new Error("发送按钮状态已改变，未发送");
  } else {
    await page.keyboard.type(text);
  }
  const sentAt = Date.now();
  beforeSend();
  if (send) await send.click({ timeout: 3000 });
  else await page.keyboard.press("Enter");
  // 提交后只能观察。没有跳转不能证明未派发，绝不补点发送。
  await waitFor(() => /\/assistant\/chat\/(?:[^/?#]*:)?thread:[^/?#]+/.test(decodeURIComponent(page.url())), {
    timeoutMs, intervalMs: 300,
    get message() {
      return /\/assistant\/home/.test(page.url())
        ? "发送后仍在首页，提交结果待核实，请勿重发"
        : "发送后未识别到会话，提交结果待核实，请勿重发";
    },
  });
  const marker = text.match(/^\[[^\]]+\]/)?.[0] ?? text.slice(0, 16);
  await waitFor(() => page.getByText(marker).filter({ visible: true }).evaluateAll((nodes) =>
    nodes.some((node) => !node.closest("aside, header, section.chat-history-section, .home-input-area, .tiptap"))), {
    timeoutMs, intervalMs: 300, message: "已进入会话但未看到本轮消息，提交结果待核实，请勿重发",
  });
  return sentAt;
}

// 消息已经发送：条款和工具授权只能在本轮会话处理，不回到输入框重发。
export async function waitForChatUsage(
  page: Page, sentAt: number, usageBefore: number, media?: "img" | "video",
  { timeoutMs = media ? 840_000 : 300_000, intervalMs = 2000, termsTimeoutMs = 180_000 } = {},
) {
  const agree = page.getByRole("button", { name: "我已知晓并同意" }).filter({ visible: true });
  const confirm = page.locator(".subapp-container button:visible", { hasText: /^\s*确定\s*$/ }).last();
  const autoAccept = !guidedRun && process.env.NAVOS_E2E_ACCEPT_MATERIAL_TERMS === "1";
  const notify = (message: string) => {
    step(message);
    if (!guidedRun) console.log(message);
  };
  let termsDeadline: number | undefined;
  let waiting = false;
  let toolPrompted = false;
  await waitFor(async () => {
    // 条款优先于一般工具卡片。弹窗仍在时不能点下层按钮或拿消耗记录提前结束。
    if (media && await agree.count()) {
      if (termsDeadline === undefined) {
        termsDeadline = Date.now() + termsTimeoutMs;
        if (autoAccept) {
          await agree.click({ timeout: 3000 });
        } else {
          notify(`[待人工处理] 请在 Navos 中阅读「素材合规承诺」，自行决定是否点击「我已知晓并同意」。最多等待${Math.ceil(termsTimeoutMs / 1000)}秒，请勿重复发送。`);
          await page.bringToFront().catch(() => {});
        }
      }
      waiting = true;
      if (Date.now() >= termsDeadline) throw new Error("「素材合规承诺」仍在等待确认。消息已发送，请核对当前会话、生成任务和积分，勿直接重跑");
      return false;
    }
    if (waiting) {
      waiting = false;
      notify("「素材合规承诺」提示已消失，继续核对本轮结果，请勿重复发送。");
    }
    if (media && !toolPrompted && await confirm.isVisible()) {
      toolPrompted = true;
      if (guidedRun) step("请在测试窗口核对工具调用和费用，自行决定是否点击确定。");
      else { console.log("[授权] 出现工具调用卡片，点击「确定」"); await confirm.click(); }
    }
    const ends = await page.locator(".chat-tool-usage").evaluateAll((els) => els.filter((e) => e.querySelector(".chat-tool-credit-value")).map((e) => Date.parse(e.querySelector("time")?.getAttribute("datetime") ?? "")));
    return ends.some((t) => t >= sentAt - 60_000) || (await page.locator(".chat-tool-usage .chat-tool-credit-value").count()) > usageBefore;
  }, {
    timeoutMs, intervalMs,
    get message() {
      if (waiting) return "「素材合规承诺」确认超时。消息已发送，请核对当前会话、生成任务和积分，勿直接重跑";
      return `${media ? 14 : 5} 分钟内本轮未结束（未出现「共消耗」）`;
    },
  });
}

async function sendAndWait(page: Page, text: string, bodiesBefore: number, media?: "img" | "video", reference?: Reference): Promise<ChatResult> {
  const balance: number[] = [];
  const onBalance = async (r: PlaywrightResponse): Promise<void> => {
    if (!r.url().includes("balancebatch/query/balance")) return;
    try { const v = ((await r.json()) as { data?: { available_balance?: number } }).data?.available_balance; if (typeof v === "number") balance.push(v); } catch { /* 忽略 */ }
  };
  // 生成类费用会延迟落账（海外图片实测超过 90 秒），先等余额稳定再取基准，避免把上一条的费用算进来
  const before = media && genBaseline !== null ? genBaseline : await readHeaderCredits(page);
  genBaseline = null;
  // 本轮结束以「共消耗 N」出现为准；桌面端生成先回「正在为你生成」，生成完成后才显示共消耗（含媒体费用）
  const usageBefore = await page.locator(".chat-tool-usage .chat-tool-credit-value").count();
  page.on("response", onBalance);
  try {
    const sentAt = await submitChat(page, text, media, 60_000, reference);
    step("已进入会话，等待本轮回复与消耗记录");
    await page.waitForTimeout(3000);
    // 生成的图片以文件卡片（.file-card__image-preview）展示；只数它，避免把头像、用户上传的参考图算进去
    const sel0 = media === "video" ? "video" : ".file-card__image-preview";
    const mediaBaseline = media ? await page.locator(`.subapp-container ${sel0}`).count() : 0;
    const sel = sel0;
    if (reference) {
      await page.locator(".subapp-container .justify-end img, .subapp-container .justify-end video")
        .first().waitFor({ state: "attached", timeout: 15_000 });
    }
    await waitForChatUsage(page, sentAt, usageBefore, media);
    const cost = parseAmount(await page.locator(".chat-tool-usage .chat-tool-credit-value").last().innerText());
    const bodies = await page.locator(".markdown-body").allInnerTexts();
    const reply = (bodies[bodies.length - 1] ?? "").trim();
    expect(bodies.length, "应新增回复").toBeGreaterThan(bodiesBefore);
    let mediaCount = 0;
    if (media) {
      // 生成是异步的：本轮对话先结束，媒体稍后才回填（视频约 2～5 分钟）。
      // 以发送后已有的数量（头像、用户上传的参考素材）为基线，只认新出现的
      await waitFor(async () => {
        const body = await page.locator(".subapp-container").first().innerText();
        const failed = body.match(/(视频|图片)生成失败[^\n]*\n?[^\n]*/);
        if (failed) throw new Error(`生成失败：${failed[0].replace(/\s+/g, " ").slice(0, 120)}`);
        // 生成工具没有真正执行（如授权请求超时后智能体改用 SVG 等替代品）不能算生成成功
        const fallback = body.match(/[^\n]*(审批请求超时|授权请求超时|工具没有运行|未能发送)[^\n]*/);
        if (fallback) throw new Error(`生成工具未执行：${fallback[0].replace(/\s+/g, " ").slice(0, 120)}`);
        mediaCount = (await page.locator(`.subapp-container ${sel}`).count()) - mediaBaseline;
        return mediaCount > 0;
      }, { timeoutMs: media === "img" ? 300_000 : 480_000, intervalMs: 3000, message: `会话中未出现生成的${media === "img" ? "图片" : "视频"}` });
    } else {
      expect(reply.length, "回复正文不应为空").toBeGreaterThan(0);
    }
    received();
    if (media) {
      await shot(page,"生成结果");
      step("已出现生成结果，等待结算与余额稳定");
      // 媒体生成的费用在任务结算后才落账，不计入「共消耗」；等 90 秒让结算与可能的追加任务都落账后再读余额
      await page.waitForTimeout(60_000);
      const after = await settledCredits(page);
      console.log(`[生成] ${text.slice(-20)} 本轮显示消耗 ${cost}，余额 ${before} → ${after}（减少 ${before - after}）`);
      return { url: page.url(), reply, cost, balanceDrop: before - after, mediaCount };
    }
    // 余额扣减：等接口余额到 before - cost（计费异步，最多 3 分钟；中途切一次路由促使刷新）
    let nudged = false;
    const start = Date.now();
    await waitFor(async () => {
      if (balance.some((v) => before - v === cost)) return true;
      if (!nudged && Date.now() - start > 30_000) { nudged = true; await refresh(page); }
      return false;
    }, { timeoutMs: 180_000, intervalMs: 3000 }).catch(() => undefined);
    // 桌面端不刷新页面时余额接口不一定再调用：没观察到扣减就等头部积分稳定后再读
    const matched = balance.some((v) => before - v === cost);
    const after = matched ? before - cost : balance.length && !DESKTOP ? balance[balance.length - 1]! : await settledCredits(page);
    console.log(`[会话] ${text.slice(-20)} 消耗 ${cost}，余额 ${before} → ${after}`);
    return { url: page.url(), reply, cost, balanceDrop: before - after, mediaCount };
  } finally {
    page.off("response", onBalance);
  }
}

type HistoryChat = { key: "A" | "B"; marker: string; url: string };

async function isCurrentChat(page: Page, chat: HistoryChat): Promise<boolean> {
  const target = new URL(chat.url);
  const current = new URL(page.url());
  if (current.origin !== target.origin || current.pathname !== target.pathname) return false;
  // 侧栏同时存在 A/B。只认会话内容区里的本轮标记，避免路由先变、正文仍为上一会话。
  const marker = await page.getByText(chat.marker).filter({ visible: true }).evaluateAll((nodes) =>
    nodes.some((node) => !node.closest("aside, header, [role=banner], section.chat-history-section, .tiptap")));
  return marker && (await page.locator(".markdown-body:visible").count()) > 0 && page.locator(".tiptap").first().isVisible();
}

export async function openHistoryChat(page: Page, chat: HistoryChat, expectedModel?: string, timeoutMs = 30_000): Promise<void> {
  if (!await isCurrentChat(page, chat)) {
    step(`从侧栏打开会话 ${chat.key}`);
    // 走客户端自己的切换逻辑；不能直接改路由或重选模型来满足保持性断言。
    const row = page.locator("section.chat-history-section div.group:visible").filter({ hasText: chat.marker });
    await row.click({ timeout: timeoutMs });
    await waitFor(() => isCurrentChat(page, chat), {
      timeoutMs, intervalMs: 200, message: `侧栏切换后未确认会话 ${chat.key} 的地址、内容及输入框`,
    });
  }
  if (expectedModel) {
    await waitForModelChip(page, expectedModel, `回到会话 ${chat.key} 后`, timeoutMs);
    if (!await isCurrentChat(page, chat)) throw new Error(`核对模型时已离开会话 ${chat.key}`);
  }
}

async function sessionRow(page: Page, keyword: string): Promise<Locator> {
  const row = page.locator("section.chat-history-section div.group").filter({ hasText: keyword }).first();
  await row.waitFor({ state: "visible", timeout: 30_000 });
  return row;
}

async function sessionRowExists(page: Page, url: string): Promise<boolean> {
  const key = decodeURIComponent(url).split("/chat/")[1]?.split("?")[0] ?? "";
  return page.evaluate((k: string) => document.body.innerHTML.includes(k), key);
}

async function openRowMenu(page: Page, row: Locator): Promise<void> {
  await row.hover();
  const box = await row.boundingBox();
  if (!box) throw new Error("会话行不可见");
  await page.mouse.click(box.x + box.width - 18, box.y + box.height / 2);
  await page.locator(".chat-history-opera-popover").first().waitFor({ state: "visible", timeout: 10_000 });
}
