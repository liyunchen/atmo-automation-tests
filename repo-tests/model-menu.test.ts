// npx vitest run --root repo-tests model-menu.test.ts
// 仅用本机 Chromium 的离线 DOM，导入模块 22 前强制禁用实机套件。
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { chromium, type Browser, type Page } from "playwright";
vi.hoisted(() => {
  process.env.NAVOS_E2E_ACCEPT_MATERIAL_TERMS = "0";
  process.env.NAVOS_TEST_LAYER = "offline";
  process.env.NAVOS_L5_TARGET = "web";
});
import { checkSuggestedPrompt, readEstimate, uploadReference, waitForChatUsage, submitChat, enterGenMode, matchesModelLabel, openHistoryChat, selectModel, setVideoParams, verifyVideoParam } from "../specs/主流程回归/22-main-flow.spec.ts";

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

// 只替换确认框依赖，不派发任何 Windows 或生成操作。
const popup = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", async (original) => ({ ...await original<typeof import("node:child_process")>(), spawnSync: popup }));
import { confirmTestAccount, createAuthProvider } from "../fixtures/auth-provider.ts";

it("W-036 识别分辨率 720p 和时长 5秒，避开隐藏入口、其他弹层与 1480p，接受重渲染", async () => {
  await page.setContent(`
    <div class="home-input-area" hidden><button class="gps-trigger">720P</button></div>
    <div class="home-input-area">
      <button class="gps-trigger" id="resolution" onclick="menu.hidden=false"><span class="gps-trigger__label">分辨率</span> 720p</button>
      <button class="gps-trigger" onclick="document.title='wrong'">时长 5秒</button>
      <span>480p</span>
    </div>
    <div class="gps-popover">画幅<button class="gps-item__label" onclick="document.title='wrong'">480p</button></div>
    <div class="el-popover" hidden id="menu"><div class="gps-popover">分辨率
      <button class="gps-item__label" onclick="document.title='wrong'">1480p</button>
      <button class="gps-item__label" onclick="resolution.outerHTML = '&lt;button class=gps-trigger&gt;分辨率：480P&lt;/button&gt;';menu.hidden=true">480p</button>
    </div></div>`);
  await setVideoParams(page, undefined, 1500);
  expect(await page.title()).toBe("");
  expect(await page.locator(".home-input-area:visible .gps-trigger").first().innerText()).toBe("分辨率：480P");
});

it("旧版裸值和不同时长均按选项切换，已选值不再点", async () => {
  await page.setContent(`<div class="home-input-area">
    <button class="gps-trigger" id="size" onclick="m.hidden=false">720P</button>
    <button class="gps-trigger" id="duration" onclick="seconds.hidden=false">10s</button></div>
    <div class="el-popover" id="m" hidden><button onclick="size.textContent='480P';m.hidden=true">480P</button></div>
    <div class="el-popover" id="seconds" hidden><button onclick="duration.textContent='5s';seconds.hidden=true">5 秒</button></div>`);
  await setVideoParams(page, undefined, 1500);
  await setVideoParams(page, undefined, 1500);
  expect(await page.locator(".gps-trigger").allInnerTexts()).toEqual(["480P", "5s"]);
  expect(await page.locator(".el-popover:visible").count()).toBe(0);
});

it("桌面 Mini 保持 480p、4 秒与关闭音频，关联弹层优先", async () => {
  await page.setContent(`<div class="home-input-area"><button class="gps-trigger">分辨率 480p</button>
    <button class="gps-trigger">时长 4 秒</button><button class="gps-trigger" id="sound" aria-controls="pick" onclick="pick.hidden=false">音频开启</button></div>
    <div class="el-popover"><button onclick="document.title='wrong'">关闭</button></div>
    <div class="el-popover" id="pick" hidden><button onclick="sound.textContent='音频关闭';pick.hidden=true"><span class="gps-item__label">关闭</span></button></div>`);
  await setVideoParams(page, [["分辨率", "480p"], ["时长", "4秒"], ["音频", "关闭"]], 1500);
  expect(await page.title()).toBe("");
  expect(await page.locator("#sound").innerText()).toBe("音频关闭");
});

it.each([
  ["缺失", "", "", /未找到唯一可见的「分辨率」/],
  ["歧义", "<button class=gps-trigger>480p</button><button class=gps-trigger>720p</button>", "", /未找到唯一可见的「分辨率」/],
  ["仅有无关面板", "<button class=gps-trigger>1080p</button>", "<div class=gps-popover>画幅<button>480p</button></div>", /菜单中未找到唯一/],
  ["相似选项", "<button class=gps-trigger>720p</button>", "<div class=el-popover><button>1480P</button></div>", /菜单中未找到唯一/],
  ["点击后仍未选中", "<button class=gps-trigger>720p</button>", "<div class=el-popover><button>480p</button></div>", /未唯一确认选中/],
  ["缺时长", "<button class=gps-trigger>480p</button>", "", /未找到唯一可见的「时长」/],
] as const)("参数%s时停止发送", async (_, trigger, menu, error) => {
  await page.setContent(`<div class="home-input-area">${trigger}<span>480p 5秒</span></div>${menu}`);
  await expect(setVideoParams(page, undefined, 500)).rejects.toThrow(error);
});

it("生成前重新核对：素材上传后恢复 720p 不能沿用原来的成功结果", async () => {
  await page.setContent(`<div class="home-input-area"><button class="gps-trigger">分辨率 480p</button><button class="gps-trigger">时长5秒</button></div>`);
  await setVideoParams(page);
  await page.locator("button").first().evaluate(el => { el.textContent = "分辨率 720p"; });
  await expect(verifyVideoParam(page, "分辨率", "480p", 350)).rejects.toThrow(/停止发送/);
});

it.each([
  [{ status: 7 }, /已选择“否”/], [{ status: 10 }, /确认超时/],
  [{ status: null, error: { code: "ETIMEDOUT" } }, /确认超时/],
  [{ status: 0 }, /未能正常运行/], [{ status: 1 }, /未能正常运行/],
  [{ status: null, error: { code: "ENOENT" } }, /未能正常运行/],
  [{ status: 6, signal: "SIGTERM" }, /未能正常运行/],
] as const)("Windows 未明确同意时中止，区分原因 %#", (result, reason) => {
  popup.mockReset().mockReturnValue(result);
  expect(confirmTestAccount).toThrow(reason);
  expect(popup).toHaveBeenCalledTimes(1);
});

it("Windows 确认前后账号显示改变时拒绝执行", async () => {
  await page.setContent(`<aside class="left-sidebar"><div class="sidebar-bottom"><div class="user-profile">测试账号甲</div></div>
    <div class="sidebar-nav"><button class="nav-item">新对话</button></div></aside>`);
  const auth = createAuthProvider("interactive-desktop");
  popup.mockReset().mockImplementation(() => {
    void page.locator(".user-profile").evaluate(el => { el.textContent = "测试账号乙"; });
    return { status: 6 };
  });
  await expect(auth.assertLoggedIn(page)).rejects.toThrow(/账号显示已变化/);
  expect(popup).toHaveBeenCalledTimes(1);
});

const submitGuard = vi.hoisted(() => vi.fn());
vi.mock("../fixtures/windows-run.ts", async (original) => ({
  ...await original<typeof import("../fixtures/windows-run.ts")>(), beforeSend: submitGuard,
}));
const videoPrompt = "[e2etest-V] 一只小猫在草地上慢慢走。";
async function setupSend() {
  submitGuard.mockReset();
  await page.route("https://navos.test/**", route => route.fulfill({ contentType: "text/html", body: '<div></div>' }));
  await page.goto("https://navos.test/1700/assistant/home");
  await page.setContent(`
    <div class="home-input-area" hidden><button class="send-btn">隐藏</button></div>
    <div class="home-input-area">
      <span>视频生成</span><span id="model">Seedance 2.0</span>
      <button class="gps-trigger" id="size">分辨率 480p</button><button class="gps-trigger">时长 5秒</button>
      <div class="tiptap" contenteditable="true"></div>
      <div class="send-btn send-btn--disabled" id="send">↑</div>
    </div><aside>[e2etest-V]</aside><main></main>
    <script>
      document.title = '';
      document.addEventListener('keydown', event => { if (event.key === 'Enter') document.title += 'Enter'; });
      send.onclick = () => { document.title += 'click'; };
    </script>`);
}

it("W-036 等待估价完成后仅点一次，再等本轮正文；忽略侧栏和隐藏按钮", async () => {
  await setupSend();
  await page.evaluate(() => {
    const send = document.querySelector<HTMLElement>("#send")!;
    document.querySelector(".tiptap")!.addEventListener("input", () => {
      setTimeout(() => send.classList.remove("send-btn--disabled"), 350);
    });
    send.addEventListener("click", () => {
      if (send.classList.contains("send-btn--disabled")) return;
      history.pushState({}, "", "/1700/assistant/chat/agent%3Amain%3Athread%3A123");
      setTimeout(() => { document.querySelector("main")!.textContent = "[e2etest-V] 一只小猫"; }, 350);
    });
  });
  await submitChat(page, videoPrompt, "video", 2400);
  expect(await page.locator("main").innerText()).toContain("[e2etest-V]");
  expect([submitGuard.mock.calls.length, await page.title()]).toEqual([1, "click"]);
});

it.each(["class", "aria", "disabled", "pointer", "multiple"])("W-036 发送受阻（%s）不登记提交、不按回车", async (mode) => {
  await setupSend();
  await page.locator("#send").evaluate((el, mode) => {
    if (mode !== "class") el.classList.remove("send-btn--disabled");
    if (mode === "aria") el.setAttribute("aria-disabled", "true");
    if (mode === "disabled") el.setAttribute("disabled", "");
    if (mode === "pointer") (el as HTMLElement).style.pointerEvents = "none";
    if (mode === "multiple") el.after(el.cloneNode(true));
  }, mode);
  await expect(submitChat(page, videoPrompt, "video", 350)).rejects.toThrow(/发送按钮.*未发送/);
  expect([submitGuard.mock.calls.length, await page.title()]).toEqual([0, ""]);
});

it.each(["size", "model", "draft"])("W-036 等待结束时参数或草稿已变（%s），不发送", async (mode) => {
  await setupSend();
  await page.evaluate(mode => {
    document.querySelector("#send")!.classList.remove("send-btn--disabled");
    if (mode === "size") document.querySelector("#size")!.textContent = "720p";
    if (mode === "model") document.querySelector("#model")!.textContent = "Seedance 2.0 Mini";
    if (mode === "draft") document.querySelector(".tiptap")!.textContent = "旧草稿";
  }, mode);
  await expect(submitChat(page, videoPrompt, "video", 500)).rejects.toThrow(/未发送|停止发送/);
  expect([submitGuard.mock.calls.length, await page.title()]).toEqual([0, ""]);
});

it.each([false, true])("W-036 点击后无回执（跳转 %s），不能凭草稿或侧栏判定成功，也不能补发", async (navigate) => {
  await setupSend();
  await page.locator("#send").evaluate((el, navigate) => {
    el.classList.remove("send-btn--disabled");
    if (navigate) el.addEventListener("click", () => history.pushState({}, "", "/1700/assistant/chat/thread:new"));
  }, navigate);
  await expect(submitChat(page, videoPrompt, "video", 500)).rejects.toThrow(navigate ? /未看到本轮消息/ : /仍在首页/);
  expect([submitGuard.mock.calls.length, await page.title()]).toEqual([1, "click"]);
});

it("W-036 点击前复核时按钮重新禁用，停止提交", async () => {
  await setupSend();
  await page.locator("#send").evaluate(el => {
    el.classList.remove("send-btn--disabled");
    document.querySelector("#size")!.textContent = "720p";
    setTimeout(() => {
      el.classList.add("send-btn--disabled");
      document.querySelector("#size")!.textContent = "480p";
    }, 450);
  });
  await expect(submitChat(page, videoPrompt, "video", 1500)).rejects.toThrow(/按钮状态已改变/);
  expect([submitGuard.mock.calls.length, await page.title()]).toEqual([0, ""]);
});

it("W-035 保留付费保护，拒绝后不触发任何发送动作", async () => {
  await setupSend();
  await page.evaluate(() => {
    document.querySelector("#send")!.classList.remove("send-btn--disabled");
    document.querySelector("#model")!.textContent = "Seedream 5 Lite";
    document.querySelector("span")!.textContent = "图片生成";
  });
  submitGuard.mockImplementationOnce(() => { throw new Error("本次未确认发送"); });
  await expect(submitChat(page, "[e2etest-I] 画猫", "img", 1000)).rejects.toThrow(/未确认发送/);
  expect([submitGuard.mock.calls.length, await page.title()]).toEqual([1, ""]);
});

it("普通对话仍用一次回车，停在首页时不再补点按钮", async () => {
  await setupSend();
  await page.locator("#send").evaluate(el => el.classList.remove("send-btn--disabled"));
  await expect(submitChat(page, "[e2etest-A] 收到", undefined, 450)).rejects.toThrow(/仍在首页/);
  expect([submitGuard.mock.calls.length, await page.title()]).toEqual([1, "Enter"]);
});

const termsTiming = { timeoutMs: 1400, intervalMs: 25, termsTimeoutMs: 950 };
async function setupTerms() {
  submitGuard.mockReset();
  await page.setContent(`<main class="subapp-container">
    <button id="agree" onclick="document.title+='agree';this.remove()">我已知晓并同意</button>
    <button id="tool" hidden onclick="document.title+='tool'">确定</button>
    <div class="chat-tool-usage"><span class="chat-tool-credit-value">旧记录</span></div></main>`);
}

it.each(["img", "video"] as const)("%s 条款等待本人操作，留在同一会话核对新消耗", async (media) => {
  await setupTerms();
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  try {
    const result = waitForChatUsage(page, Date.now(), 1, media, termsTiming);
    await vi.waitFor(() => expect(log).toHaveBeenCalledWith(expect.stringContaining("待人工处理")));
    expect(await page.title()).toBe("");
    await page.locator("#agree").click(); // 离线页面模拟用户本人确认
    await vi.waitFor(() => expect(log).toHaveBeenCalledWith(expect.stringContaining("继续核对")));
    await page.locator("main").evaluate(el => el.insertAdjacentHTML("beforeend", '<div class="chat-tool-usage"><span class="chat-tool-credit-value">本轮</span></div>'));
    await result;
    expect([await page.title(), submitGuard.mock.calls.length]).toEqual(["agree", 0]);
    expect(log.mock.calls.filter(([s]) => String(s).includes("待人工处理"))).toHaveLength(1);
  } finally { log.mockRestore(); }
});

it("条款未处理时不点底层工具确定、不以已有消耗放行，超时提示核对且不重发", async () => {
  await setupTerms();
  await page.locator("#tool").evaluate(el => el.removeAttribute("hidden"));
  await expect(waitForChatUsage(page, Date.now(), 0, "img", { ...termsTiming, termsTimeoutMs: 110 })).rejects.toThrow(/素材合规承诺.*勿直接重跑/);
  expect([await page.title(), submitGuard.mock.calls.length]).toEqual(["", 0]);
});

it("仅关闭条款不等于生成完成，旧消耗不能通过", async () => {
  await setupTerms();
  const result = waitForChatUsage(page, Date.now(), 1, "img", { ...termsTiming, timeoutMs: 450 });
  await page.waitForTimeout(100);
  await page.locator("#agree").evaluate(el => el.remove());
  await expect(result).rejects.toThrow(/未出现「共消耗」/);
  expect([await page.title(), submitGuard.mock.calls.length]).toEqual(["", 0]);
});

it("未弹条款时照常读取本轮消耗", async () => {
  await setupTerms();
  await page.locator("#agree").evaluate(el => el.setAttribute("hidden", ""));
  await waitForChatUsage(page, Date.now(), 0, "video", termsTiming);
  expect(await page.title()).toBe("");
});

// 通过本地 filechooser 走同一份真实素材，页面离线，所有发送只写测试计数器。
async function setupReference() {
  await setupSend();
  await page.locator(".home-input-area:visible").evaluate(root => {
    document.querySelector("#send")!.classList.remove("send-btn--disabled");
    root.insertAdjacentHTML("afterbegin", '<div id="grid"></div><button class="attachment-grid__add">+</button><input type="file" hidden accept="image/*,video/*"><span id="price">预计 499 积分</span>');
    const file = root.querySelector("input")!;
    const editor = root.querySelector<HTMLElement>(".tiptap")!;
    const grid = root.querySelector("#grid")!;
    root.querySelector("button")!.onclick = () => file.click();
    file.onchange = () => {
      const name = file.files![0]!.name;
      const label = name === "real_cat.jpg" ? "图片1" : name.endsWith(".mp4") ? "视频1" : "未知";
      grid.innerHTML = '<div class="attachment-grid__item"><span class="attachment-grid__reference-name">' + label + '</span><button class="attachment-grid__del">X</button></div>';
      grid.querySelector("button")!.onclick = () => { grid.replaceChildren(); editor.querySelector(".chip")?.remove(); };
      editor.innerHTML += '<span contenteditable="false" class="chip"><img><span class="chip__attach-name">' + label + '</span></span>&nbsp;\u200b';
      file.value = "";
      if (label === "视频1") setTimeout(() => { root.querySelector("#price")!.textContent = "预计1,208积分"; }, 180);
    };
    document.querySelector("#send")!.addEventListener("click", () => {
      history.pushState({}, "", "/1700/assistant/chat/thread:test");
      document.querySelector("main")!.textContent = editor.innerText;
    });
  });
}

it("W-037 → 038 → 039 清掉未发送的旧草稿和引用，分别只发送一次正确素材及正文", async () => {
  await setupReference();
  for (const id of ["IR", "VI", "VV"]) {
    const ref = id === "VV" ? "视频1" : "图片1";
    const img = id === "IR";
    await page.evaluate(img => {
      history.pushState({}, "", "/1700/assistant/home");
      document.querySelector(".home-input-area:not([hidden]) > span:not(#price)")!.textContent = img ? "图片生成" : "视频生成";
      document.querySelector("#model")!.textContent = img ? "Seedream 5 Lite" : "Seedance 2.0";
    }, img);
    await uploadReference(page, ref, 1600);
    if (id === "VV") expect(await readEstimate(page)).toBe(1208);
    const prompt = "[e2etest-" + id + "] 参考素材生成。";
    await submitChat(page, prompt, img ? "img" : "video", 1500, ref);
    expect((await page.locator("main").innerText()).replace(/[\s\u200b]+/g,"")).toEqual(ref + prompt.replace(/\s/g, ""));
  }
  expect([submitGuard.mock.calls.length, await page.title()]).toEqual([3, "clickclickclick"]);
}, 14000);

it.each(["drop", "wrong", "plain", "double", "extra", "stale", "duplicate", "replaced"])("参考素材或正文异常 %s，禁止提交", async mode => {
  await setupReference();
  await uploadReference(page, "图片1", 1500);
  await page.locator(".tiptap").evaluate((el, mode) => {
    const chip = el.querySelector(".chip__attach-name")!;
    const item = document.querySelector(".attachment-grid__item")!;
    if (mode === "drop") item.remove();
    if (mode === "wrong") chip.textContent = "视频1";
    if (mode === "plain") el.textContent = "图片1";
    if (mode === "double") chip.after(chip.cloneNode(true));
    if (mode === "extra") item.after(item.cloneNode(true));
    if (mode === "stale") el.prepend("上个草稿");
    if (mode === "duplicate") el.addEventListener("input", () => el.append("[e2etest-V] 一只小猫在草地上慢慢走。"));
    if (mode === "replaced") el.addEventListener("input", () => item.querySelector("span")!.textContent = "视频1");
  }, mode);
  await expect(submitChat(page, videoPrompt, "video", 700, "图片1")).rejects.toThrow(/未发送/);
  expect([submitGuard.mock.calls.length, await page.title()]).toEqual([0, ""]);
});

it("W-026 等待两秒后才到达的回填，推荐问只点一次", async () => {
  await setupSend();
  await page.evaluate(() => {
    const btn = document.createElement("button");
    btn.textContent = "试试这样问";
    btn.className = "scene-prompt-row";
    btn.onclick = () => {
      document.title += "once";
      setTimeout(() => { document.querySelector(".tiptap")!.textContent = "推荐问题"; }, 2300);
    };
    document.body.append(btn);
  });
  await checkSuggestedPrompt(page);
  expect([submitGuard.mock.calls.length, await page.title()]).toEqual([0, "once"]);
});
