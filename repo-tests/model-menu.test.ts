// npx vitest run --root repo-tests model-menu.test.ts
// 仅用本机 Chromium 的离线 DOM，导入模块 22 前强制禁用实机套件。
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { chromium, type Browser, type Page } from "playwright";
vi.hoisted(() => {
  process.env.NAVOS_TEST_LAYER = "offline";
  process.env.NAVOS_L5_TARGET = "web";
});
import { enterGenMode, matchesModelLabel, openHistoryChat, selectModel } from "../specs/主流程回归/22-main-flow.spec.ts";

const qwen = { vendor: "通义千问", name: "Qwen 3.8 Flash" };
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
    <div class="home-input-area" id="composer">
      <button class="model-chip" id="chip" role="button">钛极 ultra 高</button>
      <button id="agent" role="button">Navos</button>
    </div>
    <div id="loading" hidden>引擎加载中，完成后可选择模型</div>
    <div id="thinking" class="model-thinking-content" hidden><div>高</div><button id="openList">钛极 ultra</button></div>
    <div id="list" class="model-dropdown-content" hidden><div class="model-list-scroll-area">
      <button class="model-menu-item"><span class="model-item-name">钛极 ultra</span></button>
      <div style="height:450px"></div><div style="position:relative">
      <button id="vendor" class="model-vendor-trigger"><span class="model-vendor-name">${mode === "extreme" ? qwen.vendor : glm.vendor}</span></button></div>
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
        const name = item.innerText;
        chip.textContent = name + (mode === 'extreme' ? ' 极高' : ' 高');
        if (mode === 'chipless') {
          chip.classList.remove('model-chip');
          chip.setAttribute('aria-label', '选择模型');
          chip.textContent = name + '最高';
        }
        if (mode === 'highest' || mode === 'wrong-plus') {
          chip.textContent = '';
          agent.textContent = name;
          setTimeout(() => { chip.textContent = name + (mode === 'highest' ? ' 最高' : ' Plus'); }, 450);
        }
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

it("模型入口改用普通按钮角色时仍能确认选择，兼容最高推理标签", async () => {
  await setup("chipless");
  await selectModel(page, glm);
  expect(await page.locator("#clicks").textContent()).toBe(glm.name);
  expect(await page.locator("#chip").textContent()).toBe(`${glm.name}最高`);
});

it("入口短暂为空时等待真实的 GLM 5.3 Flash 最高回显", async () => {
  await setup("highest");
  await selectModel(page, glm);
  expect(await page.locator("#chip").textContent()).toBe(`${glm.name} 最高`);
  expect(await page.locator("#clicks").textContent()).toBe(glm.name);
});

it("其他按钮即使显示目标型号也不能放行，超时报告最后显示的 Plus 型号", async () => {
  await setup("wrong-plus");
  await expect(selectModel(page, glm)).rejects.toThrow(/最后回显为「GLM 5\.3 Flash Plus」/);
  expect(await page.locator("#clicks").textContent()).toBe(glm.name);
}, 16000);

it("会话 B 切换 Qwen 后显示极高，确认型号且只点一次", async () => {
  await setup("extreme", qwen.name);
  await selectModel(page, qwen);
  expect(await page.locator("#chip").innerText()).toBe("Qwen 3.8 Flash 极高");
  expect(await page.locator("#clicks").innerText()).toBe(qwen.name);
}, 15000);

it("Qwen 的极高可分行或紧贴型号，不接受其他型号及额外后缀", () => {
  expect(matchesModelLabel("Qwen 3.8 Flash极高", qwen.name)).toBe(true);
  expect(matchesModelLabel("Qwen 3.8 Flash\n极高", qwen.name)).toBe(true);
  expect(matchesModelLabel("Qwen 3.8 Flash Plus 极高", qwen.name)).toBe(false);
  expect(matchesModelLabel("Qwen 3.8 Flash 极高 Plus", qwen.name)).toBe(false);
  expect(matchesModelLabel("钛极 ultra 高", glm.name)).toBe(false);
});

it("切回会话时严格区分带编号的型号，兼容分行和紧贴的思考强度", () => {
  const deepseek = "DeepSeek V4.1 Flash 1017";
  expect(matchesModelLabel(`${deepseek}\n最高`, deepseek)).toBe(true);
  expect(matchesModelLabel("DeepSeek V4.1 Flash 10170 高", deepseek)).toBe(false);
  expect(matchesModelLabel("Qwen 3.8 Flash\u00a0最高", "Qwen 3.8 Flash")).toBe(true);
});

it("名称必须精确匹配，只容许推理级别后缀", () => {
  expect(matchesModelLabel("GLM 5.3 Flash最高", glm.name)).toBe(true);
  expect(matchesModelLabel("GLM 5.3 Flash 高", glm.name)).toBe(true);
  expect(matchesModelLabel("GLM 5.3 Flash", glm.name)).toBe(true);
  expect(matchesModelLabel("GLM 5.3 Flash Maximum", glm.name)).toBe(true);
  expect(matchesModelLabel("", glm.name)).toBe(false);
  expect(matchesModelLabel("GLM 5x3 Flash 最高", glm.name)).toBe(false);
  expect(matchesModelLabel("GLM 5.3 Flash Plus", glm.name)).toBe(false);
  expect(matchesModelLabel("GLM 5.3 Flash 1017", glm.name)).toBe(false);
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

const chatA = { key: "A", marker: "[e2etest-A]", url: "https://navos.test/1700/assistant/chat/thread:A" } as const;
const chatB = { key: "B", marker: "[e2etest-B]", url: "https://navos.test/1700/assistant/chat/thread:B" } as const;

async function setupHistory(mode: "ready" | "stale" | "wrong-model" | "wrong-path") {
  await page.route("https://navos.test/**", route => route.fulfill({ contentType: "text/html; charset=utf-8", body: `
    <aside><section class="chat-history-section">
      <div class="group" hidden>[e2etest-A]</div><div class="group">[e2etest-A2]</div>
      <div class="group" id="A">[e2etest-A] 收到</div><div class="group" id="B">[e2etest-B] 好的</div>
    </section></aside>
    <header id="title">[e2etest-B]</header>
    <main><p id="prompt">[e2etest-B] 好的</p><div class="markdown-body">好的</div>
      <div class="tiptap" contenteditable="true"></div><button class="model-chip">DeepSeek V4.1 Flash 1017 高</button>
    </main><output></output>
    <script>
      const mode = ${JSON.stringify(mode)};
      for (const row of document.querySelectorAll('.group')) row.onclick = () => {
        document.querySelector('output').textContent += row.id;
        document.querySelector('header').textContent = row.innerText;
        if (mode !== 'wrong-path') history.pushState({}, '', '/1700/assistant/chat/thread:' + row.id);
        setTimeout(() => {
          if (mode !== 'stale') document.querySelector('#prompt').textContent = row.innerText;
          document.querySelector('.model-chip').textContent = mode === 'wrong-model' ? '钛极 ultra 高'
            : row.id === 'A' ? 'GLM 5.3 Flash 最高' : 'DeepSeek V4.1 Flash 1017 高';
        }, 100);
      };
    </script>` }));
  await page.goto(chatB.url);
}

it("从侧栏切回 A、B，等正文更新；追问复用已在前台的 B", async () => {
  await setupHistory("ready");
  await openHistoryChat(page, chatA, glm.name, 2000);
  await openHistoryChat(page, chatB, "DeepSeek V4.1 Flash 1017", 2000);
  await openHistoryChat(page, chatB, undefined, 2000);
  expect(await page.locator("output").textContent()).toBe("AB");
});

it.each(["stale", "wrong-path"] as const)("不能只靠侧栏标记、地址或模型就确认会话：%s", async mode => {
  await setupHistory(mode);
  await expect(openHistoryChat(page, chatA, glm.name, 700)).rejects.toThrow(/未确认会话 A 的地址、内容及输入框/);
});

it("回到 A 显示钛极时保留真实错误，不重选 GLM 或重发消息", async () => {
  await setupHistory("wrong-model");
  await expect(openHistoryChat(page, chatA, glm.name, 800)).rejects.toThrow(/回到会话 A 后未确认模型 GLM.*钛极 ultra 高/);
  expect(await page.locator("output").textContent()).toBe("A");
});

const home = "https://navos.test/1700/assistant/home";

it.each([
  { mode: "图片生成" as const, model: "Seedream 5 Lite", balances: [1200, 1100, 1100] },
  { mode: "视频生成" as const, model: "Seedance 2.0", balances: [1200, 1200] },
])("Web $mode 先刷新当前页至余额稳定，再进入生成模式", async ({ mode, model, balances }) => {
  // 只跳过采样间隔，保留 Chromium 的真实页面重载和 DOM 读取。
  vi.spyOn(page, "waitForTimeout").mockResolvedValue(undefined);
  let loads = 0;
  await page.route(home, route => route.fulfill({ contentType: "text/html; charset=utf-8", body: `
    <span class="header-credits__value">${balances[loads++]}</span>
    <button class="plus-btn" onclick="document.querySelector('#option').hidden = false">+</button>
    <button id="option" hidden onclick="document.querySelector('#selection').hidden = false">${mode}</button>
    <div class="home-input-area"><span class="trigger-name">Navos</span>
      <div id="selection" hidden>${mode}<span class="gms-trigger__label">${model}</span></div>
    </div>` }));
  await page.goto(home);
  await enterGenMode(page, mode, model);
  expect(loads).toBe(balances.length);
  expect(page.url()).toBe(home);
  expect(await page.locator("#selection").isVisible()).toBe(true);
});

it("Web 采样刷新失败时原样抛错，不继续选择图片模型", async () => {
  await page.setContent('<span class="header-credits__value">1200</span>');
  vi.spyOn(page, "waitForTimeout").mockResolvedValue(undefined);
  const error = new Error("navigation failed");
  const reload = vi.spyOn(page, "reload").mockRejectedValue(error);
  await expect(enterGenMode(page, "图片生成", "Seedream 5 Lite")).rejects.toBe(error);
  expect(reload).toHaveBeenCalledTimes(1);
});
