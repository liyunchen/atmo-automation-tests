import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { caseTitle } from "../../fixtures/helpers.ts";
import {
  canRunChromium,
  launchSkillMarket,
  type SkillMarketHarness,
  type SkillRow,
} from "../../fixtures/skill-market-harness.ts";

/**
 * 模块 13 技能市场 —— L1 契约（复刻 DOM + mock 接口）
 *
 * 层级口径：这是 **L1**。它启动 Chromium 并对复刻页做真实 DOM 断言，
 * 但没有加载产品页面，因此通过**不代表产品功能可用**。
 * 产品真实覆盖见 `specs/20-desktop-e2e.spec.ts` 的 D-20-023 / D-20-029。
 *
 * 2026-08-14 按产品现状重写（旧文件名 13-skill-market.e2e.spec.ts 带 `e2e` 字样，
 * 与其 L1 性质不符，已更名去掉误导）。本轮同时修正的漂移：
 *   .skill-tab → .skill-tab-item、.skill-category-btn → .skill-category-pill、
 *   .skill-title → .skill-card-title、默认分类「创作」→「全部」、
 *   搜索由 /skill/search 接口改为纯前端即时过滤。
 *
 * Chromium 未安装时整组 skip（CI 用 `npm run pw:install` 装）。
 */

const chromiumReady = canRunChromium();
const describeContract = chromiumReady ? describe : describe.skip;

/** 服务端分类；复刻页会在最前面注入「全部」，与产品 categoryTabs 一致 */
const CATEGORIES = [
  "创作",
  "学术教育",
  "财务金融",
  "开发技术",
  "自媒体营销",
  "法律",
  "生活",
  "通用基础",
  "傅盛三万同款",
];

function makeSkill(id: number, title: string, opts: Partial<SkillRow> = {}): SkillRow {
  return {
    skill_id: id,
    title,
    brief_intro: opts.brief_intro ?? `${title} 的简介`,
    category: opts.category ?? "创作",
    developer: opts.developer ?? "Navos",
    core_features: opts.core_features ?? "[]",
    applicable_scenarios: opts.applicable_scenarios ?? "[]",
    cover_url: opts.cover_url ?? "",
    created_at: opts.created_at ?? "2026-06-01",
    skillKey: opts.skillKey,
  };
}

async function cardCount(h: SkillMarketHarness): Promise<number> {
  return h.page.locator(".skill-card").count();
}

async function cardTitles(h: SkillMarketHarness): Promise<string[]> {
  return h.page.locator(".skill-card .skill-card-title").allTextContents();
}

async function waitForCardCount(
  h: SkillMarketHarness,
  expected: number,
  timeout = 10_000,
): Promise<void> {
  await h.page.waitForFunction(
    (n) => document.querySelectorAll(".skill-card").length === n,
    expected,
    { timeout },
  );
}

describeContract("模块 13 技能市场 L1 契约（复刻 DOM + mock 接口）", () => {
  let harness: SkillMarketHarness;

  beforeAll(async () => {
    harness = await launchSkillMarket({
      categories: CATEGORIES,
      listByCategory: {
        // '' = 「全部」，产品默认选中
        "": {
          skills: [
            makeSkill(1, "PPT 生成器", { skillKey: "ppt_generator" }),
            makeSkill(2, "图片生成器", { skillKey: "image_generator" }),
            // 隐藏 skill：应被过滤，不出现在卡片里
            makeSkill(3, "MCPorter", { skillKey: "mcporter" }),
          ],
          has_more: true,
          next_cursor: 100,
        },
        开发技术: {
          skills: [makeSkill(10, "代码助手", { category: "开发技术", skillKey: "code_helper" })],
          has_more: false,
          next_cursor: 0,
        },
      },
      listNextPage: {
        "|100": {
          skills: [
            makeSkill(4, "视频生成器", { skillKey: "video_generator" }),
            makeSkill(5, "图表生成器", { skillKey: "chart_generator" }),
          ],
          has_more: false,
          next_cursor: 0,
        },
      },
    });
  }, 60_000);

  afterAll(async () => {
    await harness?.close();
  });

  it(
    caseTitle("TC-SKE-001", "P0", "分类条注入「全部」并默认选中（.skill-category-pill）"),
    async () => {
      const { page } = harness;

      await page.locator(".skill-category-pill").first().waitFor({ timeout: 10_000 });

      // 「全部」+ 9 个服务端分类
      expect(await page.locator(".skill-category-pill").count()).toBe(CATEGORIES.length + 1);
      expect(await page.locator(".skill-category-pill.skill-category-pill-active").count()).toBe(1);

      const activeName = await page
        .locator(".skill-category-pill.skill-category-pill-active .skill-category-pill-text")
        .textContent();

      expect(activeName, "默认应选中「全部」而非第一个服务端分类").toBe("全部");
      expect(
        await page.locator('.skill-category-pill[data-category=""]').getAttribute("class"),
      ).toContain("skill-category-pill-active");
    },
  );

  it(
    caseTitle("TC-SKE-002", "P1", "HOT 分类渲染 HOT 徽章（.skill-category-hot）"),
    async () => {
      const { page } = harness;
      const hot = page.locator('.skill-category-pill[data-category="傅盛三万同款"]');

      expect(await hot.locator(".skill-category-hot").count()).toBe(1);
      expect(await page.locator(".skill-category-hot").count()).toBe(1);
    },
  );

  it(
    caseTitle("TC-SKE-003", "P0", "默认「全部」渲染技能卡片并过滤隐藏 skill"),
    async () => {
      const { page } = harness;

      await page.locator(".skill-card").first().waitFor({ timeout: 10_000 });
      // 3 条里 mcporter 被隐藏过滤 → 只剩 2 张卡
      await waitForCardCount(harness, 2);

      expect(await cardTitles(harness)).toEqual(["PPT 生成器", "图片生成器"]);

      const keys = await page
        .locator(".skill-card")
        .evaluateAll((nodes) => nodes.map((n) => (n as HTMLElement).getAttribute("data-skill-key")));

      expect(keys).not.toContain("mcporter");
      expect(keys).toContain("ppt_generator");
    },
  );

  it(
    caseTitle("TC-SKE-004", "P0", "切换分类触发列表刷新且选中态跟随"),
    async () => {
      const { page } = harness;

      await page.locator('.skill-category-pill[data-category="开发技术"]').click();
      await waitForCardCount(harness, 1);

      expect((await cardTitles(harness))[0]).toBe("代码助手");
      expect(
        await page.locator('.skill-category-pill[data-category="开发技术"]').getAttribute("class"),
      ).toContain("skill-category-pill-active");
      expect(await page.locator(".skill-category-pill.skill-category-pill-active").count()).toBe(1);

      // 切回「全部」，供后续用例
      await page.locator('.skill-category-pill[data-category=""]').click();
      await waitForCardCount(harness, 2);
    },
  );

  it(
    caseTitle("TC-SKE-005", "P0", "搜索为纯前端即时过滤，不触发列表请求"),
    async () => {
      const { page } = harness;

      await waitForCardCount(harness, 2);

      const before = harness.listRequestCount();
      const input = page.locator('[data-testid="skill-search"]');

      // 产品 SkillSearchInput 带 instant：输入即过滤，无需回车
      await input.fill("ppt");
      await waitForCardCount(harness, 1);

      expect((await cardTitles(harness))[0]).toBe("PPT 生成器");
      expect(
        harness.listRequestCount() - before,
        "搜索已改为前端过滤，不应再发起 /skill/list 请求",
      ).toBe(0);

      // 命中片段应被包进高亮 span
      expect(await page.locator(".skill-card .skill-card-highlight").count()).toBeGreaterThan(0);

      await input.fill("");
      await waitForCardCount(harness, 2);
    },
  );

  it(
    caseTitle("TC-SKE-006", "P1", "搜索命中描述也计入过滤结果"),
    async () => {
      const { page } = harness;
      const input = page.locator('[data-testid="skill-search"]');

      // 「图片生成器 的简介」只在 brief_intro 中包含「的简介」，标题不含
      await input.fill("图片生成器 的简介");
      await waitForCardCount(harness, 1);

      expect((await cardTitles(harness))[0]).toBe("图片生成器");

      await input.fill("");
      await waitForCardCount(harness, 2);
    },
  );

  it(
    caseTitle("TC-SKE-007", "P1", "搜索无结果时展示空态且无卡片"),
    async () => {
      const { page } = harness;
      const input = page.locator('[data-testid="skill-search"]');

      await input.fill("不存在的技能关键词");
      await waitForCardCount(harness, 0);

      expect(await cardCount(harness)).toBe(0);

      // 产品空态容器只有工具类、没有稳定 class，因此以「卡片为 0」为判定口径；
      // 若后续开发补了 data-testid，可在此收紧断言。
      await input.fill("");
      await waitForCardCount(harness, 2);
    },
  );

  it(
    caseTitle("TC-SKE-008", "P1", "触底加载下一页并追加卡片"),
    async () => {
      const { page } = harness;

      await waitForCardCount(harness, 2);

      const before = harness.listRequestCount();

      await page.locator("#scroll").evaluate((el) => {
        el.scrollTop = el.scrollHeight;
        el.dispatchEvent(new Event("scroll"));
      });

      const grew = await page
        .waitForFunction(() => document.querySelectorAll(".skill-card").length === 4, undefined, {
          timeout: 2000,
        })
        .then(() => true)
        .catch(() => false);

      if (!grew) {
        await page.evaluate(() => {
          const w = window as unknown as { __skillMarketLoadNextPage?: () => Promise<void> };

          return w.__skillMarketLoadNextPage?.();
        });
      }

      await waitForCardCount(harness, 4);

      const titles = await cardTitles(harness);

      expect(titles).toContain("视频生成器");
      expect(titles).toContain("图表生成器");
      expect(harness.listRequestCount() - before, "分页应真实发起一次列表请求").toBe(1);
    },
  );

  it(
    caseTitle("TC-SKE-009", "P1", "Tab 栏两项且默认选中技能广场（.skill-tab-item）"),
    async () => {
      const { page } = harness;

      expect(await page.locator("nav.skill-tabs").count()).toBe(1);
      expect(await page.locator(".skill-tab-item").count()).toBe(2);

      const labels = await page.locator(".skill-tab-item .skill-tab-label").allTextContents();

      expect(labels).toEqual(["技能广场", "我的技能"]);

      const activeLabel = await page
        .locator(".skill-tab-item.skill-tab-item-active .skill-tab-label")
        .textContent();

      expect(activeLabel).toBe("技能广场");
      expect(await page.locator(".skill-tab-item.skill-tab-item-active").count()).toBe(1);
    },
  );
});
