// npx vitest run --root repo-tests model-menu.test.ts
// 仅用本机 Chromium 的离线 DOM，导入模块 22 前强制禁用实机套件。
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { chromium, type Browser, type Page } from "playwright";
vi.hoisted(() => { process.env.NAVOS_TEST_LAYER = "offline"; });
import { selectModel } from "../specs/主流程回归/22-main-flow.spec.ts";

const glm = { vendor: "智谱", name: "GLM 5.3 Flash" };
let browser: Browser;
let page: Page;
beforeAll(async () => { browser = await chromium.launch(); });
beforeEach(async () => { page = await browser.newPage({ offline: true }); });
afterEach(async () => { await page.close(); });
afterAll(async () => { await browser.close(); });

async function setup(mode: string, model = glm.name) {
  await page.setContent(`
    <style>.model-list-scroll-area {height:120px; overflow:auto; width:260px}
      .model-vendor-trigger {height:34px; width:240px} .model-vendor-name {pointer-events:none}</style>
    <div hidden><button class="model-chip">旧入口</button><div class="model-dropdown-content">
      <div class="model-list-scroll-area">旧菜单</div></div></div>
    <button class="model-chip" id="chip">钛极 ultra 高</button>
    <div id="loading" hidden>引擎加载中，完成后可选择模型</div>
    <div id="thinking" class="model-thinking-content" hidden><div>高</div><button id="openList">钛极 ultra</button></div>
    <div id="list" class="model-dropdown-content" hidden><div class="model-list-scroll-area">
      <button class="model-menu-item"><span class="model-item-name">钛极 ultra</span></button>
      <div style="height:450px"></div><div style="position:relative">
      <button id="vendor" class="model-vendor-trigger"><span class="model-vendor-name">智谱</span></button></div>
      <div style="height:250px"></div></div></div>
    <div class="model-submenu-content" id="sub" hidden>
      <button class="model-menu-item"><span class="model-item-name">GLM 5.3 Flash Plus</span></button>
      <button class="model-menu-item"><span class="model-item-name">${model}</span></button></div>
    <output id="clicks"></output>
    <script>
      const mode = ${JSON.stringify(mode)};
      let attempts = 0;
      if (mode === 'loading') { loading.hidden = false; setTimeout(() => loading.hidden = true, 350); }
      chip.onclick = () => {
        if (!loading.hidden) clicks.textContent += 'premature';
        else if (mode === 'direct') list.hidden = false;
        else thinking.hidden = !thinking.hidden;
      };
      openList.onclick = () => { thinking.hidden = true; list.hidden = false; };
      vendor.onmouseenter = () => {
        vendor.dataset.scroll = String(vendor.closest('.model-list-scroll-area').scrollTop);
        vendor.dataset.attempts = String(++attempts);
        if (['always', 'dismiss'].includes(mode) || (attempts === 1 && ['back', 'closed'].includes(mode))) {
          list.hidden = true; thinking.hidden = mode === 'closed'; return;
        }
        if (mode !== 'click') setTimeout(() => sub.hidden = false, 150);
      };
      vendor.onclick = () => { if (['click', 'dismiss'].includes(mode)) sub.hidden = false; };
      for (const item of document.querySelectorAll('.model-menu-item')) item.onclick = () => {
        clicks.textContent += item.innerText;
        chip.textContent = item.innerText + ' 高';
        sub.hidden = list.hidden = true;
      };
    </script>`);
}

it.each(["back", "closed"])("首次悬停后菜单回退或关闭，重新定位且只选一次 %s", async (mode) => {
  await setup(mode);
  await selectModel(page, glm);
  expect(await page.locator("#vendor").getAttribute("data-attempts")).toBe("2");
  expect(await page.locator("#clicks").textContent()).toBe(glm.name);
});

it("引擎就绪后滚动到厂商行，匹配嵌套文本", async () => {
  await setup("loading", "<span>GLM 5.3</span> Flash");
  await selectModel(page, glm);
  expect(await page.locator("#clicks").textContent()).toBe(glm.name);
  expect(Number(await page.locator("#vendor").getAttribute("data-scroll"))).toBeGreaterThan(0);
});

it("直接打开一级菜单时能选择一级模型", async () => {
  await setup("direct");
  await selectModel(page, { vendor: null, name: "钛极 ultra" });
  expect(await page.locator("#clicks").textContent()).toBe("钛极 ultra");
});

it.each(["click", "dismiss"])("仅点击展开或悬停即收起时能定位厂商菜单 %s", async (mode) => {
  await setup(mode);
  await selectModel(page, glm);
  expect(await page.locator("#clicks").textContent()).toBe(glm.name);
}, 15000);

it("连续退回面板只重试一次并报告状态", async () => {
  await setup("always");
  await expect(selectModel(page, glm)).rejects.toThrow(/第 2 次.*思考强度/);
  expect(await page.locator("#clicks").textContent()).toBe("");
});

it("缺失时报告真实候选，不选同前缀或近似型号", async () => {
  await setup("missing", "GLM 5x3 Flash");
  await expect(selectModel(page, glm)).rejects.toThrow(/子菜单.*GLM 5\.3 Flash Plus.*GLM 5x3 Flash/);
  expect(await page.locator("#clicks").textContent()).toBe("");
}, 20000);
