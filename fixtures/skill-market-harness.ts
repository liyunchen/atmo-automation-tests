import { existsSync } from "node:fs";
import { chromium, type Browser, type Page } from "playwright";

/**
 * 技能市场 Playwright Harness
 *
 * 真实页面：navos-mind/apps/web，路由 `/{channel}/assistant/skill`（webpack + Vue3）。
 * 这套真实 app 依赖私有 registry + 登录态 + Gateway WS，无法在本机独立起，
 * 因此这里用一个 DOM/class/交互都对齐产品模板的复刻页做 L1 契约验证。
 *
 * ⚠️ 2026-08-14 已按产品现状重做（上一版选择器与交互模型均已漂移）：
 *
 * | 旧 harness（已失效）     | 产品现状                                          |
 * |--------------------------|---------------------------------------------------|
 * | `.skill-tab`             | `nav.skill-tabs > button.skill-tab-item`          |
 * | `.skill-tab-active`      | `.skill-tab-item-active`                          |
 * | `.skill-category-btn`    | `.skill-category-bar > button.skill-category-pill`|
 * | `.skill-category-active`  | `.skill-category-pill-active`                     |
 * | `.skill-category-name`   | `.skill-category-pill-text`                       |
 * | `.skill-title`           | `.skill-card-title`（`.skill-title` 现为详情弹窗） |
 * | 默认分类「创作」          | 默认「全部」（category 传空串）                    |
 * | 搜索走 `/skill/search`   | 纯前端即时过滤 title + brief_intro，不发请求        |
 *
 * 产品侧对应文件：
 *   views/Assistant/skill/components/SkillTabs.vue
 *   views/Assistant/skill/components/SkillSearchInput.vue
 *   views/Assistant/skill/components/SkillCard.vue
 *   views/Assistant/skill/components/SkillListShell.vue
 *   views/Assistant/skill/children/skillMarket/index.vue
 *
 * 漂移防护：`specs/20-desktop-e2e.spec.ts` 的 D-20-029 会在**真实客户端页面**上
 * 校验这批选择器仍然存在。产品再改类名时该用例会失败，而不是像上一版那样
 * 让 L1 继续假绿。
 *
 * 两种运行模式：
 *  1) 默认「本地复刻模式」：本地 HTML + `page.route` 注入 `/skill/categories`、`/skill/list`。
 *  2) 「真实 app 模式」：设 `NAVOS_WEB_BASE_URL` 后直接 goto 真实页面（需登录态）。
 */

export interface SkillRow {
  skill_id: number;
  title: string;
  brief_intro: string;
  category: string;
  developer: string;
  core_features: string;
  applicable_scenarios: string;
  cover_url: string;
  created_at: string;
  /** 前端隐藏 skill（mcporter 等）会被组件按 skillKey 过滤；这里允许桩注入 skillKey 模拟。 */
  skillKey?: string;
}

export interface SkillMarketScenario {
  /** 服务端分类；复刻页会在最前面注入「全部」(id='')，与产品 categoryTabs 一致。 */
  categories: string[];
  /** key = category id（'' 表示「全部」），value = 该分类首页数据。 */
  listByCategory: Record<string, { skills: SkillRow[]; has_more?: boolean; next_cursor?: number }>;
  /** key = `${category}|${cursor}`，value = 下一页。 */
  listNextPage?: Record<string, { skills: SkillRow[]; has_more?: boolean; next_cursor?: number }>;
  /** 前端隐藏 skill key（officialSkill.ts HIDDEN_SKILL_KEYS）。 */
  hiddenSkillKeys?: string[];
  /** 命中即渲染 HOT 徽章的分类名（产品 isHotCategory）。 */
  hotCategories?: string[];
  /** Tab 文案（产品取自 i18n，复刻页允许显式指定）。 */
  tabLabels?: { market: string; mine: string };
  /** 「全部」分类文案（产品取自 i18n skill.market.tabAll）。 */
  allCategoryLabel?: string;
}

export interface SkillMarketHarness {
  page: Page;
  /** 复刻页累计发起的 /skill/list 请求数，用于断言「搜索不触发请求」。 */
  listRequestCount: () => number;
  close: () => Promise<void>;
}

export function canRunChromium(): boolean {
  try {
    return existsSync(chromium.executablePath());
  } catch {
    return false;
  }
}

export async function launchSkillMarket(
  scenario: SkillMarketScenario,
): Promise<SkillMarketHarness> {
  const browser: Browser = await chromium.launch();
  const context = await browser.newContext({
    locale: "zh-CN",
    viewport: { width: 1280, height: 900 },
  });
  const page = await context.newPage();
  const counter = { list: 0 };

  const layer = (process.env.NAVOS_TEST_LAYER ?? "L1").toUpperCase();
  const realBase = layer === "L4" || layer === "L5" ? process.env.NAVOS_WEB_BASE_URL : undefined;

  await routeSkillApis(page, scenario, counter);

  if (realBase) {
    await page.goto(`${realBase.replace(/\/$/, "")}/assistant/skill`);
  } else {
    await page.route("**/skill-market-harness.html", (route) =>
      route.fulfill({ contentType: "text/html; charset=utf-8", body: buildHarnessHtml(scenario) }),
    );
    await page.goto("https://navos.local/skill-market-harness.html");
  }

  return {
    page,
    listRequestCount: () => counter.list,
    close: async () => {
      await context.close();
      await browser.close();
    },
  };
}

async function routeSkillApis(
  page: Page,
  scenario: SkillMarketScenario,
  counter: { list: number },
): Promise<void> {
  const hidden = new Set(
    scenario.hiddenSkillKeys ?? ["mcporter", "create-skill", "find-skill", "web-extract", "qqbot"],
  );
  const filterHidden = (rows: SkillRow[]) =>
    rows.filter((row) => !row.skillKey || !hidden.has(row.skillKey));

  await page.route("**/skill/categories", (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ categories: scenario.categories, skill_count: 0 }),
    }),
  );

  await page.route("**/skill/list", async (route) => {
    counter.list += 1;

    const body = parseBody(route.request().postData());
    const category = String(body.category ?? "");
    const cursor = Number(body.cursor ?? 0);
    const next = scenario.listNextPage?.[`${category}|${cursor}`];
    const source =
      cursor > 0 && next
        ? next
        : scenario.listByCategory[category] ?? { skills: [], has_more: false, next_cursor: 0 };

    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        skills: filterHidden(source.skills),
        has_more: source.has_more ?? false,
        next_cursor: String(source.next_cursor ?? 0),
      }),
    });
  });
}

function parseBody(raw: string | null): Record<string, unknown> {
  if (!raw) {
    return {};
  }

  try {
    return JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return {};
  }
}

/**
 * 复刻页：DOM/class 与产品对齐，交互逻辑同样对齐——
 * 分类默认「全部」、搜索为纯前端即时过滤（含 `.skill-card-highlight` 高亮）、
 * 切分类清空关键词、触底追加下一页。
 */
function buildHarnessHtml(scenario: SkillMarketScenario): string {
  const config = {
    allLabel: scenario.allCategoryLabel ?? "全部",
    hot: scenario.hotCategories ?? ["傅盛三万同款", "FuSheng Sanwan", "傅盛三萬同款"],
    tabs: scenario.tabLabels ?? { market: "技能广场", mine: "我的技能" },
  };

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<title>Skill Market Harness</title>
<style>
  body { margin: 0; font-family: system-ui, sans-serif; }
  .skill-list-scroll { height: 600px; overflow-y: auto; }
  .skill-list-sticky-header { position: sticky; top: 0; background: #fff; }
  .skill-list-inner { max-width: 1000px; margin: 0 auto; }
  .skill-tabs-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 16px 48px 0; }
  .skill-tabs { display: flex; align-items: center; gap: 8px; }
  .skill-tab-item { display: inline-flex; padding: 6px 8px; border: 1px solid #edeff5; border-radius: 8px; background: transparent; cursor: pointer; }
  .skill-tab-item-active { border-color: #2b5cff; color: #2b5cff; }
  .skill-search-input input { border: 1px solid #ddd; border-radius: 8px; padding: 6px 10px; }
  .skill-category-bar { display: flex; flex-wrap: wrap; gap: 8px; padding: 28px 48px 16px; }
  .skill-category-pill { display: inline-flex; align-items: center; gap: 4px; border: none; background: #f6f6f6; border-radius: 8px; padding: 4px 12px; cursor: pointer; }
  .skill-category-pill-active { background: #111; color: #fff; }
  .skill-category-hot { font-size: 10px; color: #f97316; }
  .skill-loading-dots { display: flex; align-items: center; gap: 6px; justify-content: center; padding: 80px 0; }
  .skill-cards-grid { display: grid; grid-template-columns: repeat(2, 1fr); gap: 16px; padding: 0 48px 80px; }
  .skill-card { display: flex; flex-direction: column; padding: 16px 14px; border: 1px solid #f2f2f2; border-radius: 12px; background: #fff; cursor: pointer; }
  .skill-card-head { display: flex; align-items: center; gap: 8px; }
  .skill-card-title-wrap { flex: 1 1 0; min-width: 0; }
  .skill-card-title { display: block; font-size: 14px; margin: 0; }
  .skill-card-desc { font-size: 12px; margin: 4px 0 0; }
  .skill-card-highlight { color: #f97316; }
  .skill-empty-block { display: flex; flex-direction: column; align-items: center; padding: 80px 0; color: #64748B; }
</style>
</head>
<body>
  <div class="skill-list-scroll" id="scroll">
    <div class="skill-list-sticky-header">
      <div class="skill-list-inner">
        <div class="skill-tabs-row">
          <nav class="skill-tabs">
            <button type="button" class="skill-tab-item skill-tab-item-active" data-tab="market">
              <span class="skill-tab-label">${escapeHtml(config.tabs.market)}</span>
            </button>
            <button type="button" class="skill-tab-item" data-tab="mine">
              <span class="skill-tab-label">${escapeHtml(config.tabs.mine)}</span>
            </button>
          </nav>
          <div class="skill-search-input">
            <input data-testid="skill-search" placeholder="按名称搜索" />
          </div>
        </div>
        <div class="skill-category-bar" id="categories"></div>
      </div>
    </div>

    <div id="loading" class="skill-loading-dots" style="display:none;">
      <span></span><span></span><span></span>
    </div>

    <div id="empty" class="skill-empty-block" style="display:none;">
      <p class="empty-text">暂无可用技能</p>
    </div>

    <div id="grid" class="skill-list-inner">
      <div id="cards" class="skill-cards-grid"></div>
      <div id="loadingMore" class="skill-loading-dots" style="display:none;padding:24px 0;">
        <span></span><span></span><span></span>
      </div>
    </div>
  </div>

<script>
(function () {
  var CONFIG = ${JSON.stringify(config)};
  var state = {
    activeCategory: '',
    keyword: '',
    skills: [],
    listCursor: 0,
    listHasMore: false,
    loadingMore: false,
  };

  function el(id) { return document.getElementById(id); }

  function post(url, body) {
    return fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {}),
    }).then(function (r) { return r.json(); });
  }

  function escapeHtml(text) {
    return String(text == null ? '' : text)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  // 对齐产品 highlightKeyword：命中片段包进 .skill-card-highlight
  function highlight(text) {
    var safe = escapeHtml(text);
    var kw = state.keyword;
    if (!kw) return safe;
    var idx = safe.toLowerCase().indexOf(escapeHtml(kw).toLowerCase());
    if (idx < 0) return safe;
    var len = escapeHtml(kw).length;
    return safe.slice(0, idx)
      + '<span class="skill-card-highlight">' + safe.slice(idx, idx + len) + '</span>'
      + safe.slice(idx + len);
  }

  // 对齐产品 filteredSkills：纯前端过滤 title + brief_intro
  function filteredSkills() {
    var kw = (state.keyword || '').trim().toLowerCase();
    if (!kw) return state.skills;
    return state.skills.filter(function (s) {
      return (s.title || '').toLowerCase().indexOf(kw) >= 0
        || (s.brief_intro || '').toLowerCase().indexOf(kw) >= 0;
    });
  }

  function renderCategories(cats) {
    var box = el('categories');
    box.innerHTML = '';
    var tabs = [{ id: '', name: CONFIG.allLabel }].concat(cats.map(function (c) {
      return { id: c, name: c };
    }));
    tabs.forEach(function (tab) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'skill-category-pill'
        + (tab.id === state.activeCategory ? ' skill-category-pill-active' : '');
      btn.setAttribute('data-category', tab.id);
      var name = document.createElement('span');
      name.className = 'skill-category-pill-text';
      name.textContent = tab.name;
      btn.appendChild(name);
      if (CONFIG.hot.indexOf(tab.name) >= 0) {
        var hot = document.createElement('span');
        hot.className = 'skill-category-hot';
        hot.textContent = 'HOT';
        btn.appendChild(hot);
      }
      btn.addEventListener('click', function () { onCategoryClick(tab.id); });
      box.appendChild(btn);
    });
  }

  function renderCards() {
    var rows = filteredSkills();
    var cards = el('cards');
    cards.innerHTML = '';
    rows.forEach(function (s) {
      var card = document.createElement('div');
      card.className = 'skill-card';
      card.setAttribute('data-skill-id', String(s.skill_id));
      card.setAttribute('data-skill-key', s.skillKey || '');
      card.innerHTML =
        '<div class="skill-card-main">'
      +   '<div class="skill-card-head">'
      +     '<div class="skill-card-icon"><span class="skill-card-icon-default"></span></div>'
      +     '<div class="skill-card-title-wrap"><p class="skill-card-title">' + highlight(s.title) + '</p></div>'
      +     '<div class="skill-card-action-wrap">'
      +       '<button type="button" class="skill-card-add-btn"><span class="skill-card-add-icon"></span></button>'
      +     '</div>'
      +   '</div>'
      +   '<div class="skill-card-desc-wrap"><p class="skill-card-desc">' + highlight(s.brief_intro) + '</p></div>'
      + '</div>';
      cards.appendChild(card);
    });
    // 产品：isEmpty 时整块网格被 v-else 替换为空态
    var isEmpty = rows.length === 0;
    el('empty').style.display = isEmpty ? 'flex' : 'none';
    el('grid').style.display = isEmpty ? 'none' : 'block';
  }

  function setLoading(on) {
    el('loading').style.display = on ? 'flex' : 'none';
    if (on) { el('empty').style.display = 'none'; el('grid').style.display = 'none'; }
  }

  function fetchSkillList() {
    setLoading(true);
    var limit = state.activeCategory === '' ? 100 : 40;
    return post('/skill/list', { category: state.activeCategory, cursor: 0, limit: limit, type: 'normal' })
      .then(function (res) {
        state.skills = (res && res.skills) || [];
        state.listHasMore = !!(res && res.has_more);
        state.listCursor = res && res.next_cursor ? Number(res.next_cursor) : 0;
      })
      .finally(function () { setLoading(false); renderCards(); });
  }

  function fetchSkillListNextPage() {
    if (!state.listHasMore || state.loadingMore) return Promise.resolve();
    state.loadingMore = true;
    el('loadingMore').style.display = 'flex';
    var limit = state.activeCategory === '' ? 100 : 20;
    return post('/skill/list', { category: state.activeCategory, cursor: state.listCursor, limit: limit, type: 'normal' })
      .then(function (res) {
        state.skills = state.skills.concat((res && res.skills) || []);
        state.listHasMore = !!(res && res.has_more);
        state.listCursor = res && res.next_cursor ? Number(res.next_cursor) : 0;
      })
      .finally(function () {
        state.loadingMore = false;
        el('loadingMore').style.display = 'none';
        renderCards();
      });
  }

  // 对齐产品 onCategoryClick：切分类清空关键词后按新分类重拉
  function onCategoryClick(id) {
    state.keyword = '';
    document.querySelector('[data-testid="skill-search"]').value = '';
    state.activeCategory = id;
    Array.prototype.forEach.call(document.querySelectorAll('.skill-category-pill'), function (b) {
      b.classList.toggle('skill-category-pill-active', b.getAttribute('data-category') === id);
    });
    fetchSkillList();
  }

  function init() {
    post('/skill/categories', {}).then(function (res) {
      renderCategories((res && res.categories) || []);
      fetchSkillList();
    });

    var input = document.querySelector('[data-testid="skill-search"]');
    // 产品 SkillSearchInput 带 instant：输入即过滤，无需回车，也不发请求
    input.addEventListener('input', function () {
      state.keyword = (input.value || '').trim();
      renderCards();
    });

    el('scroll').addEventListener('scroll', function () {
      var sc = el('scroll');
      if (sc.scrollHeight - sc.scrollTop - sc.clientHeight < 200) {
        fetchSkillListNextPage();
      }
    });
  }

  // 暴露给 E2E：卡片不足以撑出滚动条时直接触发触底加载
  window.__skillMarketLoadNextPage = fetchSkillListNextPage;

  init();
})();
</script>
</body>
</html>`;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
