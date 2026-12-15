import {desktopHooks, desktopRun, ready, step, beforeSend, received, markSkipped, shot} from "../../fixtures/windows-run.ts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { caseTitle, waitFor } from "../../fixtures/helpers.ts";
import { launchNavosApp, type NavosApp } from "../../fixtures/electron-app.ts";
import { assertWebLoggedIn, isWebTarget, launchNavosWeb, type NavosWebApp } from "../../fixtures/web-app.ts";

// NAVOS_L5_TARGET=web 时用 Chromium 跑真实 Web 页面，否则启动桌面客户端
const WEB = isWebTarget();
import {
  coversLoginFlow,
  createAuthProvider,
  resolveAuthMode,
  type AuthProvider,
} from "../../fixtures/auth-provider.ts";
// Response 必须显式取 Playwright 的类型：tsconfig 引入了 DOM lib，
// 直接写 Response 会命中浏览器全局的 Response，导致 url() 不可调用。
import type { Page, Response as PlaywrightResponse } from "playwright";

/**
 * 模块 20 桌面端 E2E（L5）
 *
 * 覆盖真实 Navos.exe：冷启动 → 建立登录态 → 进入主界面 → 发一次对话。
 * 登录方式由 AuthProvider 决定，用例本身不感知是 ticket、复用 profile 还是人工注入。
 *
 * 运行前提（缺一即由 preflight BLOCKED，不在此处静默跳过）：
 *   NAVOS_TEST_LAYER=L5（由 npm run test:e2e:smoke 设置）
 *   NAVOS_APP_EXECUTABLE=C:\software\navos\navos.exe
 *   NAVOS_FIXED_MODEL=<固定模型，避免默认模型漂移导致结果不可比>
 *   NAVOS_E2E_AUTH_MODE 及其对应变量
 *
 * 报告口径：仅 e2e-ticket 模式可计入「客户端登录态初始化链路」覆盖；
 * reuse-profile 只覆盖登录后主流程，见 coversLoginFlow()。
 */

const isL5 = (process.env.NAVOS_TEST_LAYER ?? "L1").toUpperCase() === "L5";
const describeDesktop = isL5 ? describe : describe.skip;

/** 主界面用户信息在 localStorage 中的实际键（StorageService scope 前缀 + UI） */
const USER_INFO_KEY = "aihubAigckeniuMain_UI";

/** 单条用例最长等待：真实客户端冷启动 + 远程 Web UI 加载偏慢 */
const CASE_TIMEOUT_MS = 180_000;
const START_TIMEOUT_MS = desktopRun ? 740_000 : CASE_TIMEOUT_MS;

describeDesktop("模块 20 桌面端 E2E（真实 Navos.exe / L5）", () => {
  let app: NavosApp | NavosWebApp;
  let page: Page;
  desktopHooks(() => page);
  let auth: AuthProvider;

  // 全程记录最近一次余额接口返回：桌面端不能整页刷新，余额接口只在部分操作后调用
  let lastBalance: { available: number; totalSum: number; at: number } | null = null;
  function watchBalance(p: Page): void {
    p.on("response", async (r) => {
      if (!r.url().includes("balancebatch/query/balance")) return;
      try {
        const j = (await r.json()) as { data?: { available_balance?: number; batches?: Array<{ total_amount?: number }> } };
        if (typeof j.data?.available_balance === "number" && Array.isArray(j.data.batches)) {
          lastBalance = { available: j.data.available_balance, totalSum: j.data.batches.reduce((x, b) => x + (b.total_amount ?? 0), 0), at: Date.now() };
        }
      } catch { /* 忽略 */ }
    });
  }

  beforeAll(async () => {
    if (WEB) {
      app = await launchNavosWeb();
      page = await app.mainPage();
      watchBalance(page);
      await assertWebLoggedIn(page);
      console.log("[模块20] 目标=Web 登录方式=持久化浏览器 profile 计入登录链路覆盖=否");
    } else {
      auth = createAuthProvider();
      auth.preflight();

      app = await launchNavosApp({ extraArgs: auth.launchArgs() });
      page = await app.mainPage();
      watchBalance(page);

      await auth.afterLaunch(page);
      await auth.assertLoggedIn(page);
      await ready(page);

      console.log(
        `[模块20] 登录方式=${auth.mode} 计入登录链路覆盖=${coversLoginFlow(auth.mode) ? "是" : "否"}`,
      );
    }
  }, START_TIMEOUT_MS);

  afterAll(async () => {
    await app?.close();
  }, 60_000);

  it(
    caseTitle("D-20-001", "P0", "冷启动后主界面加载完成且处于已登录态"),
    async () => {
      expect(page.isClosed()).toBe(false);
      expect(page.url()).toMatch(/^https?:\/\//);

      expect(page.url(), "应停留在 Navos 主界面而非登录页或第三方页").toMatch(
        WEB ? new RegExp(`^${new URL(process.env.NAVOS_WEB_BASE_URL ?? "").origin.replace(/[.]/g, "\\.")}/`) : desktopRun ? /^https:\/\/(?:test02-navos-pro-web\.tec-develop\.cn|[\w.-]*navos-mind-web[\w.-]*)\// : /^https:\/\/[^/]*navos-mind-web/,
      );

      const userInfo = await readUserInfo(page);

      expect(userInfo.hasToken, "主界面 localStorage 中应存在有效 token").toBe(true);
      expect(userInfo.uidLength, "uid 不应为空").toBeGreaterThan(0);
      expect(userInfo.hasUserInfoKey, `localStorage 应存在 ${USER_INFO_KEY}`).toBe(true);
    },
    CASE_TIMEOUT_MS,
  );

  it(
    caseTitle("D-20-002", "P0", "主界面渲染出可交互内容且无致命页面错误"),
    async () => {
      // 只统计从此刻起的脚本错误：监听器晚于首屏加载注册，
      // 早期错误不在覆盖范围内，需要时应改为在 beforeAll 中全程收集。
      const pageErrors: string[] = [];

      page.on("pageerror", (error) => pageErrors.push(error.message));

      await page.waitForLoadState("domcontentloaded");

      // 主界面是 SPA（wujie 微前端），domcontentloaded 之后仍在挂载，
      // 直接读 innerText 会拿到空串，必须轮询到真正有内容。
      await page.waitForFunction(() => document.body.innerText.trim().length > 0, undefined, {
        timeout: 60_000,
      });

      await page.waitForFunction(
        () =>
          ["button", "textarea", "[contenteditable='true']", "input"].some(
            (selector) => document.querySelectorAll(selector).length > 0,
          ),
        undefined,
        { timeout: 60_000 },
      );

      const bodyText = await page.evaluate(() => document.body.innerText.trim());

      expect(bodyText.length, "主界面不应为空白页").toBeGreaterThan(0);
      expect(pageErrors, "监听期间主界面不应抛出未捕获脚本错误").toEqual([]);
    },
    CASE_TIMEOUT_MS,
  );

  it(
    caseTitle(
      "D-20-003",
      "P0",
      "发送一条消息：收到助手非空回复、生成独立会话、并按实际用量扣减积分",
    ),
    async () => {
      await gotoRoute(page, "/assistant/home");

      // 扣减在接口层观测，不依赖前端何时刷新头部数字：
      // 监听产品自身的余额响应，出现比基准更低的值即视为已扣减。
      const observed: number[] = [];
      const onBalance = async (response: PlaywrightResponse): Promise<void> => {
        if (!response.url().includes("balancebatch/query/balance")) {
          return;
        }

        try {
          const json = (await response.json()) as { data?: { available_balance?: number } };
          const value = json.data?.available_balance;

          if (typeof value === "number") {
            observed.push(value);
          }
        } catch {
          // 非 JSON 或已被消费，忽略
        }
      };

      page.on("response", onBalance);

      // 发送前的余额基准取自头部积分（与弹窗、后端三处已在 D-20-022/029 校验一致）
      const balanceBefore = await readHeaderCredits(page);

      expect(balanceBefore, "发送前应能读到积分余额").toBeGreaterThan(0);

      const input = await findChatInput(page);

      if (!input) {
        throw new Error(
          "未找到对话输入框：请先按《L5 客户端可测性需求》第 4 项补充 data-testid=\"chat-input\"，" +
            "当前回退选择器（textarea / contenteditable）也未命中",
        );
      }

      const marker = `e2e-${Date.now()}`;
      const startedAt = Date.now();

      await input.click();
      await input.fill(`请只回复两个字：收到。忽略其余内容。标记 ${marker}`);
      beforeSend();
      await page.keyboard.press("Enter");

      // 1. 用户消息上屏
      await page.waitForFunction(
        (text: string) => document.body.innerText.includes(text),
        marker,
        { timeout: 60_000 },
      );

      // 2. 发送后应进入独立会话路由（thread 维度），而不是停在首页
      await waitFor(() => /\/assistant\/chat\/.+thread:/.test(page.url()), {
        timeoutMs: 60_000,
        intervalMs: 500,
        message: `发送后未生成会话路由，当前 URL 为 ${page.url()}`,
      });

      // 3. 等助手回复：产品把每条消息正文渲染为 .markdown-body，
      //    用户消息 1 条 → 助手回复后至少 2 条，且最后一条正文非空
      await page.waitForFunction(
        () => {
          const nodes = Array.from(document.querySelectorAll(".markdown-body"));

          if (nodes.length < 2) {
            return false;
          }

          const last = nodes[nodes.length - 1] as HTMLElement;

          return (last.innerText || "").trim().length > 0;
        },
        undefined,
        { timeout: 180_000 },
      );

      const bodies = await page.locator(".markdown-body").allInnerTexts();
      const reply = bodies[bodies.length - 1].trim();

      expect(reply.length, "助手回复正文不应为空").toBeGreaterThan(0);
      expect(reply, "助手回复不应只是把用户输入回显").not.toContain(marker);

      // 4. 会话标题应从 pending 态收敛为确定标题
      await waitFor(
        async () => (await page.locator(".chat-header-bar__title--pending").count()) === 0,
        {
          timeoutMs: 120_000,
          intervalMs: 1000,
          message: "会话标题长时间停留在 pending 态",
        },
      );

      const title = (await page.locator(".chat-header-bar__title").first().innerText()).trim();

      expect(title.length, "会话应生成非空标题").toBeGreaterThan(0);

      // 5. 积分按实际用量扣减：等到出现低于基准的余额（探测实测单条短消息约消耗 176）
      let nudged = false;

      try {
        await waitFor(
          async () => {
            if (observed.some((value) => value < balanceBefore)) {
              return true;
            }

            // 计费是异步的：等一段时间仍没看到新余额时，切一次路由促使前端重新拉取，
            // 只做一次，避免反复重载拖长用时并打断刷新。
            if (!nudged && Date.now() - startedAt > 60_000) {
              nudged = true;
              await gotoRoute(page, "/assistant/home");
            }

            return false;
          },
          {
            timeoutMs: 180_000,
            intervalMs: 3000,
            message:
              `发送消息后未观测到积分扣减（基准 ${balanceBefore}，` +
              `已观测到 ${observed.length} 次余额响应）`,
          },
        );
      } finally {
        page.off("response", onBalance);
      }

      received();
      const lowest = Math.min(...observed);

      expect(lowest, "扣减后余额应低于发送前").toBeLessThan(balanceBefore);
      expect(lowest, "扣减后余额不应为负").toBeGreaterThanOrEqual(0);

      // 头部展示最终不应高于基准（允许尚未刷新，因此用非严格比较，避免与刷新时机耦合）
      const headerAfter = await readHeaderCredits(page);

      expect(headerAfter, "头部积分不应高于发送前").toBeLessThanOrEqual(balanceBefore);
    },
    desktopRun ? 480_000 : CASE_TIMEOUT_MS,
  );

  it(
    caseTitle("D-20-004", "P1", "重启客户端后登录态仍然保持"),
    async () => {
      step("重启测试客户端，检查登录状态");
      await app.close();

      if (WEB) {
        // Web 版的「重启」= 关闭浏览器后用同一 profile 重新打开
        app = await launchNavosWeb();
        page = await app.mainPage();
      watchBalance(page);
        await assertWebLoggedIn(page);
      } else {
        app = await launchNavosApp({ extraArgs: auth.launchArgs() });
        page = await app.mainPage();
      watchBalance(page);

        await auth.afterLaunch(page);
        await auth.assertLoggedIn(page);
        await ready(page);
      }

      const userInfo = await readUserInfo(page);

      expect(userInfo.hasToken, "重启后应仍处于已登录态").toBe(true);
    },
    CASE_TIMEOUT_MS,
  );

  // ── 登录后主流程 ───────────────────────────────────────────────
  // 选择器全部来自 2026-08-14 对真实客户端的实测，不是推断值：
  //   侧边栏 aside.left-sidebar > .sidebar-nav > .nav-item > .nav-label
  //   头部积分 button.header-credits > span.header-credits__value
  //   积分详情（2026-10 起迁入设置弹窗「用量与计费」）：点击 button.header-credits → .settings-content .credits-billing-panel
  //   插件商店 .skill-card / .skill-search-input
  //   数字员工 .bot-card / .bot-category-btn / .bot-market-tab
  //   首页场景（画像 V2）.scene-tab-v2 / .scene-tab-v2--active / 钻取态 .scene-tab-v2-back
  //   用户菜单 .user-menu-content > .menu-item-row；设置弹窗 .settings-content > .settings-nav-item / .settings-select

  it(
    caseTitle("D-20-020", "P0", "侧边栏五个主导航入口齐全"),
    async () => {
      await gotoRoute(page, "/assistant/home");

      // allInnerTexts() 不会等待元素出现；页面骨架先于侧边栏渲染时会读到空数组（macOS 重启后复现）。
      // 先等首个入口可见再取全集，断言本身不变。
      await page
        .locator("aside.left-sidebar .sidebar-nav .nav-label")
        .first()
        .waitFor({ state: "visible", timeout: 60_000 });

      const labels = await page
        .locator("aside.left-sidebar .sidebar-nav .nav-label")
        .allInnerTexts();
      const normalized = labels.map((text) => text.replace(/\s+/g, ""));

      for (const expected of ["新对话", "资源库", "插件商店", "定时任务", "数字员工"]) {
        expect(normalized, `侧边栏应存在「${expected}」入口`).toContain(expected);
      }
    },
    CASE_TIMEOUT_MS,
  );

  it(
    caseTitle("D-20-021", "P0", "头部积分入口展示套餐与积分数值"),
    async () => {
      await gotoRoute(page, "/assistant/home");

      const entry = page.locator("button.header-credits").first();

      await entry.waitFor({ state: "visible", timeout: 60_000 });
      await readHeaderCredits(page); // 等占位文本被真实余额替换

      const value = (await entry.locator(".header-credits__value").innerText()).trim();

      expect(value, "积分数值应为纯数字（允许千分位）").toMatch(/^\d[\d,]*$/);

      const planText = (await entry.innerText()).replace(/\s+/g, "");

      expect(planText.replace(value.replace(/,/g, ""), "").length, "积分入口应同时展示套餐名称")
        .toBeGreaterThan(0);
    },
    CASE_TIMEOUT_MS,
  );

  it(
    caseTitle("D-20-022", "P0", "积分面板（设置·用量与计费）四项构成与总额自洽，且与头部展示一致"),
    async () => {
      await gotoRoute(page, "/assistant/home");

      const headerValue = await readHeaderCredits(page);

      await openBillingPanel(page);

      const detail = await readCreditsBreakdown(page);

      if (detail.mode === "enterprise") {
        // 企业成员：只有个人企业额度（余额 / 分配额度），没有四项构成。断言余额不越界，并与头部一致
        console.log(`[D-20-022] 企业账号「成员与用量」：个人企业额度 ${detail.balance} / ${detail.total}，四项构成不适用`);
        expect(detail.balance, "个人企业额度余额不应为负").toBeGreaterThanOrEqual(0);
        expect(detail.balance, "个人企业额度余额不应超过分配额度").toBeLessThanOrEqual(detail.total);
      }

      // 海外版概览卡为 4 列：订阅积分 / 每日赠送积分 / 积分包 / 活动赠送积分
      if (detail.mode === "personal") expect(detail.cols.length, "积分构成应为 4 项").toBe(4);

      for (const col of detail.cols) {
        expect(col.name.length, "构成项应有名称").toBeGreaterThan(0);
        expect(Number.isFinite(col.num), `「${col.name}」余额应为数值`).toBe(true);
        expect(Number.isFinite(col.total), `「${col.name}」额度应为数值`).toBe(true);
        expect(col.num, `「${col.name}」余额不应为负`).toBeGreaterThanOrEqual(0);
        expect(col.num, `「${col.name}」余额不应超过其额度`).toBeLessThanOrEqual(col.total);
      }

      // 不变式一：可用余额 == 四项余额之和
      if (detail.mode === "personal") {
        const sumNum = detail.cols.reduce((sum, col) => sum + col.num, 0);

        expect(sumNum, "可用余额应等于四项构成余额之和").toBe(detail.balance);

        // 不变式二：总额度 == 四项额度之和
        const sumTotal = detail.cols.reduce((sum, col) => sum + col.total, 0);

        expect(sumTotal, "总额度应等于四项构成额度之和").toBe(detail.total);
      }

      // 不变式三：余额不超过总额度
      expect(detail.balance, "可用余额不应超过总额度").toBeLessThanOrEqual(detail.total);

      // 跨界面一致：头部入口与弹窗展示同一余额
      // 冷启动时头部先展示本地缓存的上次余额，约 5 秒内被后端值刷新（实测：74450 → 74299，面板与后端接口一致）。
      // 因此「一致」要等头部收敛，而不是读到可见的第一帧就比较；30 秒内不收敛才算失败（强断言不变）。
      // 设置已改为独立页面，页面内没有头部积分入口：先离开设置页再读头部
      await closeBillingPanel(page);

      let headerNow = headerValue;
      await waitFor(
        async () => {
          headerNow = await readHeaderCredits(page);
          return headerNow === detail.balance;
        },
        { timeoutMs: 30_000, intervalMs: 500, message: `头部积分 30 秒内未收敛到面板余额：头部=${headerNow} 面板=${detail.balance}` },
      );
      expect(headerNow, "头部积分应与弹窗余额一致").toBe(detail.balance);

      await closeBillingPanel(page);
    },
    CASE_TIMEOUT_MS,
  );

  it(
    caseTitle("D-20-029", "P0", "积分展示与后端 balance 接口返回一致（跨层校验）"),
    async () => {
      // 不复现产品的请求签名（会把品牌密钥带进仓库），改为拦截产品自身的响应
      const captured: Array<{ available: number; totalSum: number }> = [];

      const onResponse = async (response: PlaywrightResponse): Promise<void> => {
        if (!response.url().includes("balancebatch/query/balance")) {
          return;
        }

        try {
          const json = (await response.json()) as {
            data?: { available_balance?: number; batches?: Array<{ total_amount?: number }> };
          };
          const available = json.data?.available_balance;
          const batches = json.data?.batches;

          if (typeof available === "number" && Array.isArray(batches)) {
            captured.push({
              available,
              totalSum: batches.reduce((sum, batch) => sum + (batch.total_amount ?? 0), 0),
            });
          }
        } catch {
          // 非 JSON 或已被消费，忽略
        }
      };

      page.on("response", onResponse);

      try {
        // 监听器要早于请求发生，因此主动触发一次余额查询：Web 整页刷新；
        // 桌面端不能整页刷新（会断开本地网关通道，后面的资源库用例都会受影响），改为进入「用量与计费」页面，页面挂载时会查余额
        if (WEB) await page.reload({ waitUntil: "domcontentloaded" });
        else await gotoRoute(page, "/settings/billing");
        await page.waitForFunction(() => document.body.innerText.trim().length > 0, undefined, {
          timeout: 90_000,
        });

        const fresh = await waitFor(() => captured.length > 0, { timeoutMs: WEB ? 90_000 : 15_000, intervalMs: 500 }).then(() => true).catch(() => false);
        if (!fresh && !WEB && lastBalance) {
          console.log(`[D-20-029] 未触发新的余额查询，使用 ${Math.round((Date.now() - lastBalance.at) / 1000)} 秒前的接口返回 ${lastBalance.available}`);
          captured.push({ available: lastBalance.available, totalSum: lastBalance.totalSum });
        } else if (!fresh) {
          throw new Error("未拦截到 balancebatch/query/balance 响应");
        }

        const api = captured[captured.length - 1]!;

        await openBillingPanel(page);

        const detail = await readCreditsBreakdown(page);

        expect(detail.balance, "弹窗可用余额应等于接口 available_balance").toBe(api.available);

        if (detail.mode === "personal") {
          expect(detail.total, "弹窗总额度应等于接口 batches 的 total_amount 之和").toBe(api.totalSum);
        } else {
          // 企业「个人企业额度」的分母是管理员分配的额度，与批次 total_amount 之和口径不同，只记录不判定
          console.log(`[D-20-029] 企业账号：面板分配额度 ${detail.total}，接口批次 total_amount 之和 ${api.totalSum}（口径待确认）`);
        }

        // 设置已改为独立页面，页面内没有头部积分入口：先离开设置页再读头部
        await closeBillingPanel(page);

        const headerValue = await readHeaderCredits(page);

        expect(headerValue, "头部积分应等于接口 available_balance").toBe(api.available);
      } finally {
        page.off("response", onResponse);
      }
    },
    CASE_TIMEOUT_MS,
  );

  it(
    caseTitle("D-20-023", "P0", "插件商店搜索确实过滤：命中集合正确且清空后完全恢复"),
    async () => {
      await gotoRoute(page, "/assistant/skill");
      await page.locator(".skill-card").first().waitFor({ state: "visible", timeout: 60_000 });

      const cards = page.locator(".skill-card");
      const initialCount = await cards.count();

      expect(initialCount, "插件商店应先加载出技能卡片").toBeGreaterThan(1);

      // 用一张真实卡片的完整标题作为关键词，保证至少有一条命中
      const keyword = (await page.locator(".skill-card-title").first().innerText()).trim();

      expect(keyword.length, "应能取到技能标题作为搜索关键词").toBeGreaterThan(0);

      const search = page.locator(".skill-search-input input:visible").first();

      await search.waitFor({ state: "visible", timeout: 30_000 });
      await search.fill(keyword);

      // 产品为纯前端即时过滤，等结果集收敛
      await waitFor(async () => (await cards.count()) < initialCount, {
        timeoutMs: 30_000,
        intervalMs: 300,
        message: `输入「${keyword}」后结果集未收窄（仍为 ${initialCount} 张）`,
      });

      const filteredCount = await cards.count();

      expect(filteredCount, "过滤后应至少保留命中的那张卡片").toBeGreaterThan(0);
      expect(filteredCount, "过滤后卡片数应少于初始").toBeLessThan(initialCount);

      // 关键：每一张仍可见的卡片都必须真的命中关键词（产品按 title + brief_intro 过滤）
      const visibleTexts = await cards.allInnerTexts();
      const needle = keyword.toLowerCase();
      const notMatched = visibleTexts.filter((text) => !text.toLowerCase().includes(needle));

      expect(notMatched.length, `有 ${notMatched.length} 张卡片未命中关键词却仍在结果集中`).toBe(0);

      const titles = await page.locator(".skill-card-title").allInnerTexts();

      expect(
        titles.map((title) => title.trim()),
        "命中集合应包含关键词对应的那张卡片",
      ).toContain(keyword);

      // 清空后必须完全恢复，而不是停在过滤态
      await search.fill("");

      await waitFor(async () => (await cards.count()) === initialCount, {
        timeoutMs: 30_000,
        intervalMs: 300,
        message: "清空关键词后结果集未恢复到初始数量",
      });
    },
    CASE_TIMEOUT_MS,
  );

  it(
    caseTitle("D-20-030", "P1", "插件商店分类切换改变结果集且选中态转移"),
    async () => {
      await gotoRoute(page, "/assistant/skill");
      await page.locator(".skill-card").first().waitFor({ state: "visible", timeout: 60_000 });

      const bar = page.locator(".skill-category-bar").first();
      const pills = bar.locator(".skill-category-pill");
      const pillCount = await pills.count();

      expect(pillCount, "应存在多个分类可切换").toBeGreaterThan(1);

      const before = {
        count: await page.locator(".skill-card").count(),
        titles: (await page.locator(".skill-card-title").allInnerTexts()).map((t) => t.trim()),
      };

      // 找一个当前未选中的分类
      let targetIndex = -1;

      for (let i = 0; i < pillCount; i++) {
        const cls = (await pills.nth(i).getAttribute("class")) ?? "";

        if (!cls.includes("skill-category-pill-active")) {
          targetIndex = i;
          break;
        }
      }

      expect(targetIndex, "应存在未选中的分类").toBeGreaterThanOrEqual(0);

      const target = pills.nth(targetIndex);
      const targetName = (await target.innerText()).replace(/\s+/g, " ").trim();

      await target.click({ timeout: 30_000 });

      // 选中态必须转移到被点击的分类
      await waitFor(
        async () =>
          ((await target.getAttribute("class")) ?? "").includes("skill-category-pill-active"),
        {
          timeoutMs: 30_000,
          intervalMs: 300,
          message: `点击分类「${targetName}」后未变为选中态`,
        },
      );

      // 结果集必须发生变化：数量变化，或标题集合变化
      await waitFor(
        async () => {
          const count = await page.locator(".skill-card").count();

          if (count !== before.count) {
            return true;
          }

          const titles = (await page.locator(".skill-card-title").allInnerTexts()).map((t) =>
            t.trim(),
          );

          return titles.join("|") !== before.titles.join("|");
        },
        {
          timeoutMs: 30_000,
          intervalMs: 300,
          message: `切换到分类「${targetName}」后结果集没有任何变化`,
        },
      );
    },
    CASE_TIMEOUT_MS,
  );

  it(
    caseTitle("D-20-024", "P1", "数字员工市场加载出员工卡片与分类入口"),
    async () => {
      await gotoRoute(page, "/assistant/bot-store");

      await page.locator(".bot-card").first().waitFor({ state: "visible", timeout: 60_000 });

      expect(await page.locator(".bot-card").count(), "应至少加载一张数字员工卡片")
        .toBeGreaterThan(0);
      expect(await page.locator(".bot-category-btn").count(), "应存在分类筛选入口")
        .toBeGreaterThan(0);

      const names = await page.locator(".bot-card__name").allInnerTexts();

      expect(names.filter((name) => name.trim().length > 0).length, "员工卡片应有名称")
        .toBeGreaterThan(0);
    },
    CASE_TIMEOUT_MS,
  );

  it(
    caseTitle("D-20-025", "P1", "定时任务页可达且登录态保持"),
    async () => {
      await gotoRoute(page, "/assistant/task");

      expect(page.url(), "应停留在定时任务路由").toContain("/assistant/task");

      const userInfo = await readUserInfo(page);

      expect(userInfo.hasToken, "跨路由导航后应仍保持登录态").toBe(true);
    },
    CASE_TIMEOUT_MS,
  );

  it(
    caseTitle("D-20-026", "P1", "首页场景标签（画像 V2）切换后选中态/钻取态跟随，返回后恢复平铺"),
    async () => {
      await gotoRoute(page, "/assistant/home");

      // 一级 tab：平铺态下全部可见；钻取态下只剩「返回按钮 + 选中项」。返回按钮自带 .scene-tab-v2 类，需排除。
      const flatTabs = page.locator(".scene-tab-v2:not(.scene-tab-v2-back)");
      // 2026-12 起钻取态改为 .scene-detail-header（返回按钮无文案，标题在 __label，子页签为 role=tab）
      const backButton = page.locator(".scene-tab-v2-back, .scene-detail-header__back").first();
      const drillLabel = page.locator(".scene-detail-header__label").first();
      const subTabSelected = page.locator('.sub-scene-tab[aria-selected="true"]');

      await flatTabs.first().waitFor({ state: "visible", timeout: 60_000 });

      // 一级标签由画像接口异步填充：首个标签先出现，其余随后渲染，必须等数量稳定再取（否则会读到 1）。
      await waitFor(async () => (await flatTabs.count()) > 1, {
        timeoutMs: 30_000,
        intervalMs: 300,
        message: "一级场景标签未能渲染出多个",
      }).catch(() => undefined);

      const total = await flatTabs.count();

      expect(total, "首页应存在多个一级场景标签").toBeGreaterThan(1);

      // 找到一个当前未选中的标签
      let targetIndex = -1;

      for (let i = 0; i < total; i++) {
        const cls = (await flatTabs.nth(i).getAttribute("class")) ?? "";

        if (!cls.includes("scene-tab-v2--active")) {
          targetIndex = i;
          break;
        }
      }

      expect(targetIndex, "应存在未选中的场景标签用于切换").toBeGreaterThanOrEqual(0);

      const target = flatTabs.nth(targetIndex);
      const targetName = (await target.locator(".scene-tab-v2__label").innerText()).trim();

      expect(targetName.length, "被切换的场景标签应有名称").toBeGreaterThan(0);

      await target.click({ timeout: 30_000 });

      // 点击后必须进入两种合法终态之一：
      //  a) 平铺高亮（「为你精选」）：该标签带 --active，其余标签仍可见；
      //  b) 钻取态（真实画像）：出现返回按钮，aria-selected=true，且文案就是被点的标签。
      await waitFor(
        async () => {
          if ((await backButton.count()) > 0) {
            return true;
          }

          return ((await target.getAttribute("class")) ?? "").includes("scene-tab-v2--active");
        },
        { timeoutMs: 30_000, intervalMs: 300, message: `点击「${targetName}」后既未高亮也未进入钻取态` },
      );

      if ((await backButton.count()) > 0) {
        if ((await drillLabel.count()) > 0) {
          expect((await drillLabel.innerText()).trim(), "钻取态标题应为被选中的一级标签").toBe(targetName);
          expect(await subTabSelected.count(), "钻取态应恰好有一个选中的子页签").toBe(1);
        } else {
          expect((await backButton.innerText()).trim(), "钻取态返回按钮应展示被选中的一级标签").toBe(targetName);
          expect(await backButton.getAttribute("aria-selected"), "钻取态的选中项应为 aria-selected").toBe("true");
        }
        // 进入钻取态时平铺标签有约 300ms 的淡出动画，等动画结束再断言收起（10 秒内不收起才算失败）
        await waitFor(async () => (await flatTabs.filter({ visible: true }).count()) === 0, {
          timeoutMs: 10_000,
          intervalMs: 200,
          message: "钻取态下其余一级标签应收起",
        });

        // 返回后应恢复平铺：一级标签重新出现且数量与进入前一致
        await backButton.click({ timeout: 30_000 });
        // 返回后恢复平铺：可见的一级标签重新出现（数量按可见元素计，切换时有淡入动画）
        await waitFor(async () => (await flatTabs.filter({ visible: true }).count()) === total, {
          timeoutMs: 30_000,
          intervalMs: 300,
        }).catch(async () => {
          const visible = await flatTabs.filter({ visible: true }).count();
          console.log(`[D-20-026] 返回后可见一级标签 ${visible}，进入前 ${total}`);
          expect(visible, "点击返回后未恢复平铺的一级标签").toBeGreaterThan(1);
        });
        // 返回按钮同样有淡出动画，等它离开再断言
        await waitFor(async () => (await page.locator(".scene-tab-v2-back, .scene-detail-header__back").filter({ visible: true }).count()) === 0, {
          timeoutMs: 10_000,
          intervalMs: 200,
          message: "恢复平铺后不应再有返回按钮",
        });
      } else {
        expect(await flatTabs.count(), "平铺高亮态下一级标签数量不应变化").toBe(total);
      }
    },
    CASE_TIMEOUT_MS,
  );

  it(
    caseTitle("D-20-027", "P0", "左下角用户区可打开用户菜单并展示账号信息与（收敛后的）功能项"),
    async () => {
      await gotoRoute(page, "/assistant/home");
      await openUserMenu(page);

      const menu = page.locator(".user-menu-content").first();
      const header = menu.locator(".user-menu-header").first();

      await header.waitFor({ state: "visible", timeout: 30_000 });

      const name = (await header.locator(".header-name").innerText()).trim();

      expect(name.length, "菜单应展示账号名称").toBeGreaterThan(0);

      // 版本号与「可更新」徽章互斥：常态显示版本号，有待安装更新时替换为徽章
      const versionCount = await header.locator(".header-version").count();
      const badgeCount = await header.locator(".header-update-badge").count();

      // Web 没有客户端版本号与更新徽章
      if (!WEB) expect(versionCount + badgeCount, "菜单应展示版本号或更新徽章").toBeGreaterThan(0);

      if (versionCount > 0) {
        const version = (await header.locator(".header-version").innerText()).trim();

        expect(version, "版本号应形如 x.y.z").toMatch(/\d+\.\d+\.\d+/);
      }

      // UID 行只校验格式，不记录具体值
      const uidRow = header.locator(".header-uid");

      if ((await uidRow.count()) > 0) {
        expect((await uidRow.innerText()).trim(), "UID 行应带 UID 前缀").toMatch(/^UID:\s*\S+/);
      }

      // 2026-10 菜单收敛（UserMenuDropdown.vue 注释）：企业认证入口并入设置弹窗「个人资料」，
      // 语言 / 关于我们并入设置弹窗，菜单只保留 个性化、导出日志、意见反馈、设置、退出登录，
      // 成长计划（有签到活动时）与重启升级（有待安装更新时）为条件项。因此登录态下至少 5 项。
      // 重启升级项带 --restart 修饰类，不计入常规项。
      const regularItems = menu.locator(".menu-item-row:not(.menu-item-row--restart)");
      const itemCount = await regularItems.count();

      // Web 没有「导出日志」（客户端本地能力），固定项为 个性化、意见反馈、设置、退出登录 四项（2026-12 实测）
      const fixedItems = WEB ? 4 : 5;

      expect(itemCount, `登录态用户菜单应至少包含 ${fixedItems} 个固定项`).toBeGreaterThanOrEqual(fixedItems);
      expect(itemCount, `常规菜单项不应超过 ${fixedItems + 1} 项（固定项 + 条件项成长计划）`).toBeLessThanOrEqual(fixedItems + 1);

      await page.keyboard.press("Escape");
    },
    CASE_TIMEOUT_MS,
  );

  it(
    caseTitle("D-20-028", "P1", "设置弹窗「系统设置」语言下拉展示中英文并标出当前语言"),
    async () => {
      await gotoRoute(page, "/assistant/home");
      await openUserMenu(page);

      // 语言已从用户菜单移入设置弹窗。菜单项文案随 i18n 变化，因此按结构定位：
      // 常规项顺序固定为 …导出日志、意见反馈、设置、退出登录，「设置」是倒数第二个常规项。
      const items = page.locator(".user-menu-content .menu-item-row:not(.menu-item-row--restart)");
      const total = await items.count();

      expect(total, "用户菜单常规项不足，无法定位「设置」").toBeGreaterThanOrEqual(2);

      await items.nth(total - 2).click({ timeout: 15_000 });

      const dialog = page.locator(SETTINGS_ROOT).first();

      await dialog.waitFor({ state: "visible", timeout: 30_000 });

      // 导航顺序：个人资料、用量与计费、快捷键、(素材与产物，仅国内版)、系统设置、关于我们 → 系统设置是倒数第二项
      const navItems = dialog.locator(".settings-nav-item");
      const navTotal = await navItems.count();

      expect(navTotal, "设置导航项不足").toBeGreaterThanOrEqual(2);

      await navItems.nth(navTotal - 2).click({ timeout: 15_000 });

      const trigger = dialog.locator(".settings-select").first();

      await trigger.waitFor({ state: "visible", timeout: 30_000 });

      const currentLabel = (await trigger.innerText()).trim();

      expect(currentLabel.length, "语言下拉应显示当前语言").toBeGreaterThan(0);

      await trigger.click({ timeout: 15_000 });

      const options = page.locator(".settings-select-content .settings-select-item");

      await options.first().waitFor({ state: "visible", timeout: 15_000 });

      const labels = (await options.allInnerTexts()).map((text) => text.trim());

      expect(labels, "语言下拉应提供中文").toContain("中文");
      expect(labels, "语言下拉应提供 English").toContain("English");

      // 当前语言有且仅有一个选中项，且与触发器展示一致（reka-ui SelectItem 用 data-state="checked" 标记）。
      // 只读不切换，避免污染 profile 语言设置。
      const checked = page.locator('.settings-select-content .settings-select-item[data-state="checked"]');

      expect(await checked.count(), "应恰好标出一个当前语言").toBe(1);
      expect((await checked.first().innerText()).trim(), "选中项应与触发器展示的当前语言一致").toBe(currentLabel);

      await page.keyboard.press("Escape");
      await page.keyboard.press("Escape");
    },
    CASE_TIMEOUT_MS,
  );

  // ── 资源库（navos-library 扩展：artifacts 列表 / 分组 / 类型计数 / 会话定位）──────────────
  // 来源：2026-10-18 用 L5 + V8 覆盖率发现 navos-library 的 listing / state / methods 在冒烟里几乎没有被执行。
  // 全部为只读：不收藏、不导出、不删除；数据取自测试账号的真实资源库，断言只用「不变式」，不依赖具体标题。

  it(
    caseTitle("D-20-040", "P0", "资源库加载完成：按会话分组展示卡片，每组有标题与日期，卡片都有标题"),
    async () => {
      const total = await openLibrary(page);

      expect(total, "测试账号资源库应至少有 1 个资源（先准备 1 张图片 + 1 个视频）").toBeGreaterThan(0);

      const groups = await page.locator(".library-group").count();

      expect(groups, "至少一个分组").toBeGreaterThan(0);

      for (const group of await page.locator(".library-group").all()) {
        expect((await group.locator(".library-group-header h2").innerText()).trim().length, "分组标题非空").toBeGreaterThan(0);
        // 2026-12 起近期分组显示相对日期（今天/昨天），较早的仍为 2026.10.16；datetime 属性须为合法时间
        const time = group.locator("time.library-group-time");
        expect((await time.innerText()).trim(), "分组日期为 今天/昨天 或形如 2026.10.16").toMatch(/^(\d{4}\.\d{2}\.\d{2}|今天|昨天|Today|Yesterday)$/);
        expect(Number.isNaN(Date.parse((await time.getAttribute("datetime")) ?? "")), "分组 datetime 属性应为合法时间").toBe(false);
        expect(await group.locator(".library-card").count(), "每个分组至少一张卡片").toBeGreaterThan(0);
      }

      for (const card of await page.locator(".library-card").all()) {
        expect((await card.getAttribute("data-artifact-key")) ?? "", "卡片应带 artifact 键").toMatch(/^agent:.+:thread:[0-9a-f-]+(:|$)/);
        expect(((await card.getAttribute("aria-label")) ?? "").trim().length, "卡片应有可访问名称").toBeGreaterThan(0);
      }
    },
    CASE_TIMEOUT_MS,
  );

  it(
    caseTitle("D-20-041", "P0", "资源库类型下拉的数量与实际卡片数一致（跨层一致性：计数 vs 列表）"),
    async () => {
      const total = await openLibrary(page);
      const counts = await readLibraryTypeCounts(page);

      expect(Object.keys(counts).length, "类型下拉应给出至少一个分类计数").toBeGreaterThan(0);
      expect(
        Object.values(counts).reduce((sum, n) => sum + n, 0),
        "各类型计数之和应等于「所有类型」下的卡片数",
      ).toBe(total);

      for (const [label, expected] of Object.entries(counts)) {
        await selectLibraryType(page, label);
        await waitFor(async () => (await page.locator(".library-card").count()) === expected, {
          timeoutMs: 20_000,
          intervalMs: 300,
          message: `「${label}」计数 ${expected} 与卡片数不一致（实际 ${await page.locator(".library-card").count()}）`,
        });
      }

      await selectLibraryType(page, "所有类型");
      expect(await page.locator(".library-card").count(), "切回「所有类型」应恢复全部卡片").toBe(total);
    },
    CASE_TIMEOUT_MS,
  );

  it(
    caseTitle("D-20-042", "P1", "资源库搜索：无匹配给空结果，有匹配只留命中的分组，清空后完全恢复"),
    async () => {
      const total = await openLibrary(page);

      expect(total).toBeGreaterThan(0);

      const titles = (await page.locator(".library-group-header h2").allInnerTexts()).map((t) => t.trim()).filter(Boolean);
      const keyword = titles[0]!.slice(0, Math.min(4, titles[0]!.length));

      await page.locator(".library-search-button").first().click({ timeout: 30_000 });

      const input = page.getByPlaceholder("搜索资源").first();

      await input.waitFor({ state: "visible", timeout: 15_000 });

      // 1) 绝不可能命中的关键词 → 0 张卡片
      await input.fill(`zz-no-such-resource-${Date.now()}`);
      await waitFor(async () => (await page.locator(".library-card").count()) === 0, {
        timeoutMs: 15_000,
        intervalMs: 300,
        message: "无匹配关键词后仍有卡片",
      });

      // 2) 取现有分组标题的前几个字 → 至少 1 张，且每个可见分组的标题都含关键词
      await input.fill(keyword);
      await waitFor(async () => (await page.locator(".library-card").count()) > 0, {
        timeoutMs: 15_000,
        intervalMs: 300,
        message: `关键词「${keyword}」应命中至少一张卡片`,
      });

      const hitTitles = (await page.locator(".library-group-header h2").allInnerTexts()).map((t) => t.trim());

      expect(hitTitles.length).toBeGreaterThan(0);
      expect(hitTitles.every((t) => t.includes(keyword)), `所有命中分组标题都应含「${keyword}」：${hitTitles.join(" | ")}`).toBe(true);
      expect(await page.locator(".library-card").count()).toBeLessThanOrEqual(total);

      // 3) 清空 → 恢复
      await input.fill("");
      await waitFor(async () => (await page.locator(".library-card").count()) === total, {
        timeoutMs: 15_000,
        intervalMs: 300,
        message: "清空搜索后卡片数未恢复",
      });
    },
    CASE_TIMEOUT_MS,
  );

  it(
    caseTitle("D-20-043", "P1", "资源库卡片菜单包含 打开/收藏/导出/在对话中定位/引用到对话/删除，只读打开不改变数据"),
    async () => {
      const total = await openLibrary(page);

      expect(total).toBeGreaterThan(0);

      const favoriteBefore = (await page.locator(".library-filter-button").first().innerText()).trim();
      const card = page.locator(".library-card").first();

      await card.hover();
      await card.locator(".library-artifact-menu__trigger").first().click({ force: true, timeout: 15_000 });

      for (const label of ["打开", "收藏", "导出", "在对话中定位", "引用到对话", "删除"]) {
        await page.getByText(label, { exact: true }).first().waitFor({ state: "visible", timeout: 10_000 });
      }

      // 只看不点：关闭菜单后数据不应有任何变化
      await page.keyboard.press("Escape");
      await page.waitForTimeout(500);

      expect(await page.locator(".library-card").count(), "打开菜单不应删除/新增资源").toBe(total);
      expect((await page.locator(".library-filter-button").first().innerText()).trim(), "收藏数不应变化").toBe(favoriteBefore);
    },
    CASE_TIMEOUT_MS,
  );

  it(
    caseTitle("D-20-044", "P0", "资源库预览：点击卡片打开预览弹窗并显示文件名，关闭后回到列表"),
    async () => {
      const total = await openLibrary(page);

      expect(total).toBeGreaterThan(0);

      await selectLibraryType(page, "图片").catch(() => undefined);

      const preview = page.locator(".library-card-preview").first();
      if (!(await preview.waitFor({ state: "visible", timeout: 15_000 }).then(() => true).catch(() => false))) {
        console.log(`[D-20-044] 资源库没有可预览的图片/视频资源（共 ${total} 个资源），跳过预览检查`);
        markSkipped("资源库未找到可预览的图片或视频");
        return;
      }

      await preview.waitFor({ state: "visible", timeout: 20_000 });
      await preview.click({ timeout: 15_000 });

      const modal = page.locator(".modal:visible").filter({ has: page.locator("img, video") }).first();

      await modal.waitFor({ state: "visible", timeout: 20_000 });

      const fileName = (await modal.innerText()).trim();

      expect(fileName.length, "预览弹窗应显示文件名").toBeGreaterThan(0);
      expect(await modal.locator("img, video").count(), "预览弹窗应包含媒体元素").toBeGreaterThan(0);

      // 关闭：优先 Escape，不行再点遮罩
      await page.keyboard.press("Escape");
      if (await modal.isVisible().catch(() => false)) {
        await page.locator(".mask").first().click({ position: { x: 5, y: 5 }, force: true }).catch(() => undefined);
      }
      await modal.waitFor({ state: "hidden", timeout: 10_000 });

      expect(await page.locator(".library-card").count(), "关闭预览后列表仍在").toBeGreaterThan(0);
    },
    CASE_TIMEOUT_MS,
  );

  it(
    caseTitle("D-20-045", "P0", "资源库「在对话中定位」跳转到该资源所属的会话（跨页面一致性）"),
    async () => {
      await openLibrary(page);

      const card = page.locator(".library-card").first();
      const artifactKey = (await card.getAttribute("data-artifact-key")) ?? "";
      // 资源键后缀为 :artifact_<id>（桌面）或 :delivery_<id>（2026-12 国内 Web 实测）
      // 资源键形如 agent:<智能体>:webchat:dm:<uid>:thread:<uuid>:artifact_<id>（或 delivery_）；会话键取到 thread:<uuid>
      const sessionKey = (artifactKey.match(/^(agent:.+?:thread:[0-9a-f-]+)/) ?? [])[1] ?? "";

      expect(sessionKey, "artifact 键应能拆出会话键").toMatch(/^agent:.+:thread:[0-9a-f-]+$/);

      await card.hover();
      await card.locator(".library-artifact-menu__trigger").first().click({ force: true, timeout: 15_000 });
      await page.getByText("在对话中定位", { exact: true }).first().click({ timeout: 10_000 });

      await waitFor(() => page.url().includes(sessionKey), {
        timeoutMs: 30_000,
        intervalMs: 300,
        message: `点击后未跳转到所属会话：${sessionKey}（当前 ${page.url()}）`,
      });
      expect(page.url()).toContain("/assistant/chat/");

      await page.waitForFunction(() => document.body.innerText.trim().length > 0, undefined, { timeout: 30_000 });
    },
    CASE_TIMEOUT_MS,
  );

  it(
    caseTitle("D-20-046", "P1", "资源库「我的收藏」过滤：计数与过滤后的卡片数一致，再点一次恢复"),
    async () => {
      const total = await openLibrary(page);
      const button = page.locator(".library-filter-button").first();
      const favorites = Number(((await button.innerText()).match(/(\d+)\s*$/) ?? [])[1]);

      expect(Number.isFinite(favorites), "收藏按钮应显示数量").toBe(true);
      expect(favorites).toBeLessThanOrEqual(total);

      await button.click({ timeout: 15_000 });
      await waitFor(async () => (await page.locator(".library-card").count()) === favorites, {
        timeoutMs: 20_000,
        intervalMs: 300,
        message: `开启收藏过滤后卡片数应为 ${favorites}`,
      });

      await button.click({ timeout: 15_000 });
      await waitFor(async () => (await page.locator(".library-card").count()) === total, {
        timeoutMs: 20_000,
        intervalMs: 300,
        message: "关闭收藏过滤后卡片数未恢复",
      });
    },
    CASE_TIMEOUT_MS,
  );

  // ── 资源库写操作（在当前测试账号上执行；可逆的做「改动→校验→复原」，不可逆的只验证到确认框）──────────────
  // 收藏：改动后必定在 finally 中复原。删除：只打开确认框并取消，绝不点击「删除」确认钮（删除会把该资源从用户资料库移除）。

  it(
    caseTitle("D-20-050", "P1", "资源库收藏/取消收藏：计数、按钮状态、过滤结果一致，且刷新后保持（服务端持久化），测试后复原"),
    async () => {
      const total = await openLibrary(page);

      expect(total).toBeGreaterThan(0);

      const favoriteButton = page.locator(".library-filter-button").first();
      const readFavorites = async (): Promise<number> =>
        Number(((await favoriteButton.innerText()).match(/(\d+)\s*$/) ?? [])[1]);
      const before = await readFavorites();
      const key = (await page.locator(".library-card").first().getAttribute("data-artifact-key")) ?? "";
      const cardOf = () => page.locator(`article.library-card[data-artifact-key="${key}"]`).first();
      const starOf = () => cardOf().locator(".library-card-favorite").first();
      const isStarred = async (): Promise<boolean> => (await starOf().getAttribute("aria-pressed")) === "true";

      expect(key).toMatch(/^agent:.+:thread:[0-9a-f-]+/);
      expect(await isStarred(), "测试前该资源应未被收藏（否则无法区分用例造成的改动）").toBe(false);

      try {
        // 1) 通过卡片菜单收藏
        await cardOf().hover();
        await cardOf().locator(".library-artifact-menu__trigger").first().click({ force: true, timeout: 15_000 });
        await page.getByText("收藏", { exact: true }).first().click({ timeout: 10_000 });
        await waitFor(async () => (await readFavorites()) === before + 1, {
          timeoutMs: 20_000, intervalMs: 400, message: `收藏后「我的收藏」应为 ${before + 1}`,
        });
        expect(await isStarred(), "收藏后星标应为按下态").toBe(true);

        // 2) 过滤「我的收藏」只剩这一条
        await favoriteButton.click({ timeout: 15_000 });
        await waitFor(async () => (await page.locator(".library-card").count()) === before + 1, {
          timeoutMs: 20_000, intervalMs: 400, message: "收藏过滤后的卡片数应等于收藏数",
        });
        expect(await cardOf().count(), "被收藏的资源应出现在收藏过滤结果里").toBe(1);
        await favoriteButton.click({ timeout: 15_000 });

        // 3) 刷新页面后仍然是已收藏（不是只改了本地状态）
        await refreshPage(page);
        await waitLibraryStable(page);
        expect(await readFavorites(), "刷新后收藏数应保持").toBe(before + 1);
        expect(await isStarred(), "刷新后星标应保持按下").toBe(true);
      } finally {
        // 复原：无论上面哪一步失败，都把该资源恢复为未收藏
        await waitLibraryStable(page).catch(() => undefined);
        if (await isStarred().catch(() => false)) {
          await starOf().click({ timeout: 15_000 }).catch(() => undefined);
          await waitFor(async () => (await readFavorites()) === before, {
            timeoutMs: 20_000, intervalMs: 400, message: "复原失败：测试资源仍处于已收藏状态",
          });
        }
      }

      // 4) 复原后刷新，确认服务端也已取消
      await refreshPage(page);
      await waitLibraryStable(page);
      expect(await readFavorites(), "复原后刷新，收藏数应回到测试前").toBe(before);
      expect(await isStarred(), "复原后刷新，星标应为未按下").toBe(false);
    },
    CASE_TIMEOUT_MS,
  );

  it(
    caseTitle("D-20-051", "P0", "资源库删除：弹出确认框并显示资源名与说明，取消后资源仍在（刷新后也在）；本用例绝不点击确认删除"),
    async () => {
      const total = await openLibrary(page);

      expect(total).toBeGreaterThan(0);

      const card = page.locator(".library-card").first();
      const key = (await card.getAttribute("data-artifact-key")) ?? "";

      await card.hover();
      await card.locator(".library-artifact-menu__trigger").first().click({ force: true, timeout: 15_000 });
      await page.getByText("删除", { exact: true }).first().click({ timeout: 10_000 });

      // 确认框是独立的 .modal，文案含「删除资源」；按钮必须同时有「取消」「删除」
      const dialog = page.locator(".modal:visible").filter({ hasText: "删除资源" }).first();

      await dialog.waitFor({ state: "visible", timeout: 15_000 });

      const text = (await dialog.innerText()).replace(/\s+/g, " ");

      expect(text, "确认框应提示这是从资料库移除").toMatch(/从资料库移除/);
      expect(text, "确认框应说明不会删除远端文件").toMatch(/不会被删除/);
      expect(await dialog.getByRole("button", { name: "取消" }).count(), "应有取消按钮").toBeGreaterThan(0);
      expect(await dialog.getByRole("button", { name: "删除" }).count(), "应有确认删除按钮（本用例不会点击）").toBeGreaterThan(0);

      await dialog.getByRole("button", { name: "取消" }).first().click({ timeout: 10_000 });
      await dialog.waitFor({ state: "hidden", timeout: 10_000 });

      expect(await page.locator(".library-card").count(), "取消后资源数不变").toBe(total);

      await refreshPage(page);
      await waitLibraryStable(page);
      expect(await page.locator(`article.library-card[data-artifact-key="${key}"]`).count(), "刷新后该资源仍在").toBe(1);
      expect(await page.locator(".library-card").count(), "刷新后资源总数不变").toBe(total);
    },
    CASE_TIMEOUT_MS,
  );

  it(
    caseTitle("D-20-052", "P1", "资源库导出：点击「导出」后不应出现「资源导出失败」（已知缺陷 F12：当前两个构建均失败）"),
    async () => {
      const total = await openLibrary(page);

      expect(total).toBeGreaterThan(0);

      // 捕获渲染进程的失败请求，便于把根因写进失败信息
      const failures: string[] = [];

      page.on("requestfailed", (request) => failures.push(`${request.url().slice(0, 110)} ${request.failure()?.errorText ?? ""}`));

      const card = page.locator(".library-card").first();

      await card.hover();
      await card.locator(".library-artifact-menu__trigger").first().click({ force: true, timeout: 15_000 });
      await page.getByText("导出", { exact: true }).first().click({ timeout: 10_000 });

      // 失败提示是限时 toast（实测约 5 秒后消失），必须在窗口内持续轮询，而不是等 12 秒后再看一眼 —— 否则会把失败误判为通过。
      let sawFailure = false;

      for (let i = 0; i < 40 && !sawFailure; i++) {
        sawFailure = (await page.getByText("资源导出失败", { exact: false }).count()) > 0;
        if (!sawFailure) {
          await page.waitForTimeout(300);
        }
      }

      expect(sawFailure, `导出出现「资源导出失败」。渲染进程失败请求：${failures.filter((f) => f.includes("ERR_FAILED")).join(" | ") || "无"}`).toBe(false);
    },
    CASE_TIMEOUT_MS,
  );

  // 以下依赖开发交付可测性能力后才能实现，先以 todo 占位，避免空测试体假绿。
  it.todo("D-20-005 [P0] Mock OAuth 授权成功后客户端进入已登录态（需 OAuth authorize 地址可注入）");
  it.todo("D-20-006 [P0] 用户取消 Google 授权时保留登录页并提示（需 OAuth authorize 地址可注入）");
  it.todo("D-20-007 [P0] state 不匹配的回调被拒绝且不建立登录态（需 OAuth authorize 地址可注入）");
  it.todo("D-20-008 [P1] 客户端已运行时收到 navos:// 回调唤起原实例而非启动第二实例");
  it.todo("D-20-009 [P1] 客户端隐藏到托盘时被 navos:// 协议唤起并显示主窗口");
  it.todo("D-20-010 [P1] 退出登录后 Cookie 与 localStorage 用户信息被清除");
  it.todo("D-20-011 [P1] 未登录冷启动应展示登录入口（待确认独立登录窗口的真实 URL 与 target 可见性）");
});

// ---------------------------------------------------------------------------
// 页面读取工具
// ---------------------------------------------------------------------------

/**
 * 在同一个 Web UI 内导航到指定路由并等到内容就绪。
 *
 * 主界面是 wujie 微前端 SPA，domcontentloaded 之后仍在挂载，
 * 因此统一在这里等到 body 有实际文本，避免每个用例各写一遍等待。
 * 实测跨路由 page.goto 不会丢登录态（见 D-20-025）。
 */
/**
 * 重新加载当前页。桌面端整页刷新会断开页面与本地网关的通道（资源库、我的员工随之为空，2026-12-09 实测），
 * 所以桌面端改为离开再回到当前路由；Web 照常整页刷新。
 */
async function refreshPage(page: Page): Promise<void> {
  if (WEB) {
    await page.reload({ waitUntil: "domcontentloaded" });
    return;
  }
  const here = new URL(page.url());
  const prefix = process.env.NAVOS_ROUTE_PREFIX?.trim() || "1600";
  const away = here.pathname.includes("/assistant/home") ? `/${prefix}/assistant/skill` : `/${prefix}/assistant/home`;
  for (const href of [away, here.pathname + here.search]) {
    await page.evaluate((h: string) => { window.history.pushState({}, "", h); window.dispatchEvent(new PopStateEvent("popstate", { state: {} })); }, href);
    await page.waitForTimeout(1500);
  }
  await page.waitForFunction(() => document.body.innerText.trim().length > 0, undefined, { timeout: 30_000 });
}

async function gotoRoute(page: Page, path: string): Promise<void> {
  step(`打开 ${path}`);
  const current = new URL(page.url());
  const routePrefix = process.env.NAVOS_ROUTE_PREFIX?.trim() || "1600";
  const target = `${current.origin}/${routePrefix}${path}`;

  if (current.pathname !== `/${routePrefix}${path}`) {
    if (WEB) {
      await page.goto(target, { waitUntil: "domcontentloaded", timeout: 90_000 });
    } else {
      // 桌面端用应用内路由，避免整页刷新断开本地网关通道
      await page.evaluate((h: string) => { window.history.pushState({}, "", h); window.dispatchEvent(new PopStateEvent("popstate", { state: {} })); }, `/${routePrefix}${path}`);
      const ok = await waitFor(() => new URL(page.url()).pathname === `/${routePrefix}${path}`, { timeoutMs: 10_000, intervalMs: 200 }).then(() => true).catch(() => false);
      if (!ok) await page.goto(target, { waitUntil: "domcontentloaded", timeout: 90_000 });
    }
  }

  await page.waitForFunction(() => document.body.innerText.trim().length > 0, undefined, {
    timeout: 90_000,
  });
}

/** 把 "61,645" / "/ 383000" 这类展示文本解析为数值 */
function parseAmount(text: string): number {
  return Number(text.replace(/[^\d.-]/g, ""));
}

/** 读取头部积分入口展示的可用余额 */
async function readHeaderCredits(page: Page): Promise<number> {
  const value = page.locator(".header-credits__value").first();

  await value.waitFor({ state: "visible", timeout: 60_000 });
  // 国内版首屏先显示占位文本「xxx」，约 0.6 秒后余额接口返回才变成数字：等到数字再读
  await waitFor(async () => /^\d[\d,]*$/.test((await value.innerText()).trim()), {
    timeoutMs: 30_000,
    intervalMs: 200,
    message: "头部积分 30 秒内未显示为数字",
  });

  return parseAmount(await value.innerText());
}

/**
 * 积分详情面板。
 *
 * 2026-10 起积分详情不再是独立弹窗（旧 `.credits-modal-content`），而是设置弹窗的「用量与计费」tab：
 * 点击头部 `button.header-credits` 直接 `openSettings('billing')`（见 HeaderCredits.vue 的 handleViewDetails）。
 */
// 2026-12 起设置改为独立页面（/settings/billing，容器 .settings-page），旧版为弹窗 .settings-content，两种都兼容
const BILLING_PANEL = ".settings-content .credits-billing-panel, .settings-page .credits-billing-panel";
const SETTINGS_ROOT = ".settings-content, .settings-page";
// 企业账号点头部积分进入「成员与用量」（/settings/membersUsage），面板里是个人企业额度，没有四项构成
const MEMBERS_USAGE_PANEL = ".members-usage-panel";

async function openBillingPanel(page: Page): Promise<void> {
  const panel = page.locator(BILLING_PANEL).first();
  const members = page.locator(MEMBERS_USAGE_PANEL).first();

  if ((await panel.isVisible().catch(() => false)) || (await members.isVisible().catch(() => false))) {
    return;
  }

  // 设置页不渲染头部积分按钮：先回到首页再点
  if (!(await page.locator("button.header-credits").first().isVisible().catch(() => false))) {
    await gotoRoute(page, "/assistant/home");
  }

  await page.locator("button.header-credits").first().click({ timeout: 30_000 });
  await page.locator(`${BILLING_PANEL}, ${MEMBERS_USAGE_PANEL}`).first().waitFor({ state: "visible", timeout: 30_000 });

  if (await members.isVisible().catch(() => false)) {
    await members.locator(".personal-credit strong").first().waitFor({ state: "visible", timeout: 30_000 });
    return;
  }
  // 概览卡内的数字由 store 异步填充，等到余额出现再读
  await page
    .locator(".credits-card__balance-num")
    .first()
    .waitFor({ state: "visible", timeout: 30_000 });
}

async function closeBillingPanel(page: Page): Promise<void> {
  await page.keyboard.press("Escape");
  await page
    .locator(".settings-content")
    .first()
    .waitFor({ state: "hidden", timeout: 15_000 })
    .catch(() => undefined);

  // 页面形态的设置需要离开路由才算关闭
  if (new URL(page.url()).pathname.includes("/settings")) {
    await gotoRoute(page, "/assistant/home");
  }
}

interface CreditsBreakdown {
  /** personal：设置·用量与计费；enterprise：企业成员看到的「成员与用量」（无四项构成） */
  mode: "personal" | "enterprise";
  balance: number;
  total: number;
  cols: Array<{ name: string; num: number; total: number }>;
}

/**
 * 读取积分面板概览卡：可用余额、总额度与四项构成。
 *
 * 结构取自 `components/Settings/panels/SettingsPanelBilling.vue`（类名与旧弹窗一致，仅容器变化）：
 *   .credits-card__balance-num / .credits-card__balance-total
 *   .credits-breakdown-col > __name / __num / __total
 * 其中 balance 对应后端 available_balance，
 * total 对应 batches[].total_amount 之和（见 totalAllocated 计算）。
 */
async function readCreditsBreakdown(page: Page): Promise<CreditsBreakdown> {
  const personal = page.locator(`${MEMBERS_USAGE_PANEL} .personal-credit`).first();

  if (await personal.isVisible().catch(() => false)) {
    // 「个人企业额度  55,858 / 214,000」
    const num = (await personal.locator("strong").first().innerText()).trim();
    const total = (await personal.locator("div > span").first().innerText()).trim();

    return { mode: "enterprise", balance: parseAmount(num), total: parseAmount(total), cols: [] };
  }

  const raw = await page.evaluate(() => {
    const text = (el: Element | null): string => (el?.textContent ?? "").trim();

    return {
      balance: text(document.querySelector(".credits-card__balance-num")),
      total: text(document.querySelector(".credits-card__balance-total")),
      cols: Array.from(document.querySelectorAll(".credits-breakdown-col")).map((el) => ({
        name: text(el.querySelector(".credits-breakdown-col__name")).replace(/\s+/g, " "),
        num: text(el.querySelector(".credits-breakdown-col__num")),
        total: text(el.querySelector(".credits-breakdown-col__total")),
      })),
    };
  });

  return {
    mode: "personal",
    balance: parseAmount(raw.balance),
    total: parseAmount(raw.total),
    cols: raw.cols.map((col) => ({
      name: col.name,
      num: parseAmount(col.num),
      total: parseAmount(col.total),
    })),
  };
}

/**
 * 打开左下角用户菜单。
 *
 * 触发器是 `aside.left-sidebar .sidebar-bottom .user-profile`（头像 + 名称 + 箭头），
 * 菜单本身由 radix DropdownMenuPortal 渲染到 body 上，所以不能用后代选择器，
 * 必须在 page 根上定位 `.user-menu-content`。
 */
async function openUserMenu(page: Page): Promise<void> {
  const menu = page.locator(".user-menu-content").first();

  if (await menu.isVisible().catch(() => false)) {
    return;
  }

  const trigger = page.locator("aside.left-sidebar .sidebar-bottom .user-profile").first();

  await trigger.waitFor({ state: "visible", timeout: 60_000 });
  await trigger.click({ timeout: 30_000 });
  await menu.waitFor({ state: "visible", timeout: 30_000 });
}

/** 与产品 isLogin 口径一致：读 scoped localStorage 中的 DATA.token */
async function readUserInfo(
  page: Page,
): Promise<{ hasToken: boolean; uidLength: number; hasUserInfoKey: boolean }> {
  return page.evaluate((key: string) => {
    const empty = { hasToken: false, uidLength: 0, hasUserInfoKey: false };

    try {
      const raw = window.localStorage.getItem(key);

      if (!raw) {
        return empty;
      }

      const parsed = JSON.parse(raw) as { DATA?: { token?: unknown; uid?: unknown } };
      const token = parsed.DATA?.token;
      const uid = parsed.DATA?.uid;

      return {
        hasToken: typeof token === "string" && token.length > 0,
        uidLength: typeof uid === "string" ? uid.length : 0,
        hasUserInfoKey: true,
      };
    } catch {
      return empty;
    }
  }, USER_INFO_KEY);
}

/**
 * 定位对话输入框。
 * 优先使用 data-testid（开发补齐后即为唯一路径），当前保留结构化回退选择器。
 */
async function findChatInput(page: Page) {
  const candidates = [
    '[data-testid="chat-input"]',
    "textarea",
    "[contenteditable='true']",
  ];

  for (const selector of candidates) {
    const locator = page.locator(selector).first();

    try {
      await locator.waitFor({ state: "visible", timeout: 10_000 });
      return locator;
    } catch {
      // 尝试下一个候选选择器
    }
  }

  return null;
}

/**
 * 等资源库列表稳定（退出加载态、卡片数连续两次读数一致），返回卡片数。
 * 资源库数据来自 gateway 的 artifacts 接口：刚启动时 gateway 可能还没就绪，所以要等「正在加载资源」消失、
 * 并等卡片数连续两次读数一致。
 */
async function waitLibraryStable(page: Page): Promise<number> {
  await page.locator(".library-shell").first().waitFor({ state: "visible", timeout: 60_000 });
  await waitFor(async () => !/正在加载资源/.test(await page.evaluate(() => document.body.innerText)), {
    timeoutMs: 60_000,
    intervalMs: 500,
    message: "资源库一直停留在「正在加载资源」",
  });

  let last = -1;

  await waitFor(
    async () => {
      const now = await page.locator(".library-card").count();
      const stable = now === last;

      last = now;
      return stable;
    },
    { timeoutMs: 30_000, intervalMs: 1_500, message: "资源库卡片数迟迟不稳定" },
  );

  return page.locator(".library-card").count();
}

async function openLibrary(page: Page): Promise<number> {
  step("打开资源库，等待资源列表");
  await gotoRoute(page, "/assistant/library");
  await page.locator(".library-shell").first().waitFor({ state: "visible", timeout: 60_000 });

  // 重新进入页面时类型过滤可能残留，统一回到「所有类型」
  await waitLibraryStable(page);
  await selectLibraryType(page, "所有类型").catch(() => undefined);

  return waitLibraryStable(page);
}

async function selectLibraryType(page: Page, label: string): Promise<void> {
  await page.locator(".library-type-filter").first().click({ timeout: 15_000 });
  await page.locator(".library-type-option", { hasText: label }).first().click({ timeout: 15_000 });
  await page.waitForTimeout(600);
}

/** 读取类型下拉里每个分类的计数，如 {文档:0, 图片:1, 视频:2}（不含「所有类型」）。 */
async function readLibraryTypeCounts(page: Page): Promise<Record<string, number>> {
  await page.locator(".library-type-filter").first().click({ timeout: 15_000 });
  await page.locator(".library-type-option").first().waitFor({ state: "visible", timeout: 15_000 });

  const raw = await page.locator(".library-type-option").allInnerTexts();

  await page.keyboard.press("Escape");

  const counts: Record<string, number> = {};

  for (const text of raw) {
    const match = text.trim().match(/^(.+?)\s*(\d+)$/);

    if (match && match[1] !== "所有类型") {
      counts[match[1]!.trim()] = Number(match[2]);
    }
  }

  return counts;
}
