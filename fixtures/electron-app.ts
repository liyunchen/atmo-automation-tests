/**
 * Electron 桌面端（Windows: navos.exe / macOS: navos.app）启动与 CDP 附着层
 *
 * 职责边界：只负责「把 EXE 拉起来、连上、找到主页面、干净地关掉」。
 * 登录态如何获得，全部交给 fixtures/auth-provider.ts，本文件不感知登录方式。
 *
 * 为什么用 connectOverCDP 而不是 playwright 的 _electron：
 *   Navos 主界面不是本地 HTML，而是远程 Web UI 加载进 WebContentsView；
 *   打包后的 EXE 也无法用 electron 入口脚本方式启动。统一走调试端口附着，
 *   开发包（unpacked）与安装包（NSIS 产物）可以用同一套代码。
 *
 * 安全约束：
 *   - 调试端口只监听 127.0.0.1，端口每次随机分配，用完即关。
 *   - 只在 NAVOS_TEST_LAYER=L5 时允许启动真实客户端。
 *   - 不打印任何 ticket / token / Cookie 值，只打印是否已配置。
 */

import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createServer } from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import { shouldHideBlankPages, startCdpFilterProxy, type CdpFilterProxy } from "./cdp-filter-proxy.ts";

/**
 * 主界面 host 片段：命中任一即认为是 Navos Web UI 页面。
 *
 * 2026-08-14 在 C:\software\navos\navos.exe 实测：启动后稳定存在一个 page target，
 * URL 为 https://navos-mind-web.tec-do.com/1600/assistant/home
 * （启动瞬间先短暂出现 /1600/subDubaAgent/AiHubRoot/home）。
 * 另有一个 data:text/html 启动闪屏 page，约 15～20s 后自行销毁，
 * 因此下面的 isMainUiUrl 要求 http(s) 前缀，把闪屏排除掉。
 */
const MAIN_UI_URL_HINTS = ["navos-mind-web", "/assistant"] as const;

/**
 * 登录窗口 host/path 片段：用于区分登录窗口与主界面。
 *
 * 注意：实测干净 profile 冷启动时 CDP target 列表中**只有主界面**，
 * 未出现独立的登录窗口 page（登录入口由 Web UI 内部渲染，
 * 独立登录 BrowserWindow 应在点击登录后才创建）。
 * 其真实 URL 尚未实测确认，下面是依据 REGION_CONFIG.urls.loginUrl 的推断值；
 * 确认后请回填并收紧 loginPage() 的用法。
 */
const LOGIN_URL_HINTS = ["/login", "navos-mind-web-login"] as const;

export interface LaunchOptions {
  /** 追加到命令行的额外参数（通常由 AuthProvider.launchArgs() 提供） */
  extraArgs?: string[];
  /** 等待调试端口就绪的超时（毫秒） */
  readyTimeoutMs?: number;
  /** 等待主界面出现的超时（毫秒） */
  mainPageTimeoutMs?: number;
  /** 是否为本次启动分配独立 userData 目录（默认 true） */
  isolateUserData?: boolean;
  /**
   * 预置 userData 模板目录。
   * 传入时会整目录复制到临时目录后启动，用于「人工登录一次后复用登录态」模式。
   */
  userDataTemplate?: string;
}

export interface NavosApp {
  readonly process: ChildProcess;
  readonly browser: Browser;
  readonly context: BrowserContext;
  /** 本次使用的 userData 目录；未隔离时为 undefined */
  readonly userDataDir: string | undefined;
  readonly debugPort: number;
  /** 等待并返回 Navos 主界面页面 */
  mainPage(timeoutMs?: number): Promise<Page>;
  /** 等待并返回登录窗口页面；超时返回 null（未登录时才会出现） */
  loginPage(timeoutMs?: number): Promise<Page | null>;
  /** 关闭 CDP 连接、结束进程树、清理临时目录 */
  close(): Promise<void>;
}

// ---------------------------------------------------------------------------
// 环境与前置校验
// ---------------------------------------------------------------------------

function requireL5Layer(): void {
  const layer = (process.env.NAVOS_TEST_LAYER ?? "L1").toUpperCase();

  if (layer !== "L5") {
    throw new Error(
      `启动真实客户端仅允许在 L5 层执行，当前 NAVOS_TEST_LAYER=${layer}。` +
        "请使用 npm run test:e2e:smoke，不要在 L1 契约层拉起 EXE。",
    );
  }
}

function resolveExecutable(): string {
  const raw = process.env.NAVOS_APP_EXECUTABLE?.trim();

  if (!raw) {
    throw new Error("NAVOS_APP_EXECUTABLE 未配置：需要指向被测 Navos 可执行文件（macOS 可直接填 .app 目录）");
  }

  const path = resolve(raw);

  // macOS：允许直接传 .app 目录，解析为 Contents/MacOS/<CFBundleExecutable>
  if (process.platform === "darwin" && path.toLowerCase().endsWith(".app")) {
    const plist = join(path, "Contents", "Info.plist");
    const result = spawnSync("plutil", ["-convert", "json", "-o", "-", plist], { encoding: "utf8" });

    if (result.status !== 0) {
      throw new Error(`无法读取 ${plist}：${(result.stderr ?? "").trim()}`);
    }

    const executable = String((JSON.parse(result.stdout) as { CFBundleExecutable?: string }).CFBundleExecutable ?? "");

    if (!executable) {
      throw new Error("Info.plist 缺少 CFBundleExecutable");
    }

    return join(path, "Contents", "MacOS", executable);
  }

  return path;
}

/**
 * userData 目录参数名。
 * 默认使用 Chromium 通用开关 --user-data-dir；若客户端改为自有参数
 * （见《L5 客户端可测性需求》第 2 项），通过环境变量覆盖即可，无需改代码。
 */
function userDataArgName(): string {
  return process.env.NAVOS_APP_USER_DATA_ARG?.trim() || "--user-data-dir";
}

// ---------------------------------------------------------------------------
// 端口与进程工具
// ---------------------------------------------------------------------------

/** 向系统申请一个空闲端口，避免多 worker 并行时端口打架 */
async function findFreePort(): Promise<number> {
  return new Promise((resolvePort, rejectPort) => {
    const server = createServer();

    server.on("error", rejectPort);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();

      if (address === null || typeof address === "string") {
        server.close(() => rejectPort(new Error("无法获取空闲端口")));
        return;
      }

      const { port } = address;

      server.close(() => resolvePort(port));
    });
  });
}

async function waitForDebugEndpoint(port: number, timeoutMs: number): Promise<void> {
  const endpoint = `http://127.0.0.1:${port}/json/version`;
  const deadline = Date.now() + timeoutMs;
  let lastError = "";

  while (Date.now() < deadline) {
    try {
      const response = await fetch(endpoint);

      if (response.ok) {
        return;
      }

      lastError = `HTTP ${response.status}`;
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }

    await delay(300);
  }

  throw new Error(
    `等待调试端口 ${port} 超时（${timeoutMs}ms）。最后一次失败：${lastError}。` +
      "请确认被测包允许开启 remote debugging（见《L5 客户端可测性需求》第 3 项）。",
  );
}

function delay(ms: number): Promise<void> {
  return new Promise((done) => setTimeout(done, ms));
}

/**
 * 单实例锁守卫。
 *
 * 客户端 main/index.ts 通过 app.requestSingleInstanceLock() 做互斥：
 * 已有实例运行时，带命令行参数启动的第二实例会「静默 app.quit()」。
 * 此时调试端口不会打开，表现为等待端口超时，排障成本很高。
 * 因此启动前先探测同名进程，命中就直接给出可执行的处置建议。
 */
async function assertNoRunningInstance(executable: string): Promise<void> {
  if (process.env.NAVOS_E2E_ALLOW_EXISTING_INSTANCE === "1") {
    console.warn("[electron-app] 已跳过单实例检查（NAVOS_E2E_ALLOW_EXISTING_INSTANCE=1）");
    return;
  }

  const imageName = executable.split(/[\\/]/).pop() ?? "";

  if (!imageName || (process.platform !== "win32" && process.platform !== "darwin")) {
    return;
  }

  const isRunning = (): boolean => {
    if (process.platform === "darwin") {
      // 只匹配「命令行以主程序绝对路径开头」的进程；Helper/Crashpad 等子进程路径不同，不会误命中
      const result = spawnSync("ps", ["-axo", "command="], { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });

      return (result.stdout ?? "")
        .split("\n")
        .some((line) => line === executable || line.startsWith(`${executable} `));
    }

    const result = spawnSync("tasklist", ["/FI", `IMAGENAME eq ${imageName}`, "/NH"], {
      encoding: "utf8",
    });

    return (result.stdout ?? "").toLowerCase().includes(imageName.toLowerCase());
  };

  // 重启类用例刚 kill 完进程树时，句柄可能还在回收，给一段宽限期
  const deadline = Date.now() + 10_000;

  while (Date.now() < deadline) {
    if (!isRunning()) {
      return;
    }

    await delay(500);
  }

  throw new Error(
    `检测到 ${imageName} 已在运行：客户端存在单实例锁，带参数启动的第二实例会静默退出，` +
      "调试端口不会开启。请先完全退出正在运行的客户端（含托盘），或在确认客户端支持多实例后" +
      "设置 NAVOS_E2E_ALLOW_EXISTING_INSTANCE=1 跳过本检查。" +
      "该限制已登记为《L5 客户端可测性需求》第 8 项。",
  );
}

/** 递归收集子孙进程 pid（macOS/Linux）：Electron 主进程会派生 Helper/GPU/renderer，以及 gateway node 子进程 */
function collectDescendants(pid: number): number[] {
  const result = spawnSync("pgrep", ["-P", String(pid)], { encoding: "utf8" });
  const children = (result.stdout ?? "")
    .split("\n")
    .map((line) => Number(line.trim()))
    .filter((value) => Number.isInteger(value) && value > 0);

  return children.flatMap((child) => [...collectDescendants(child), child]);
}

/** 结束整棵进程树：Windows 用 taskkill /T；macOS/Linux 先杀子孙再杀根，避免残留 gateway 占端口/占锁 */
function killProcessTree(child: ChildProcess): void {
  if (child.exitCode !== null || child.signalCode !== null) {
    return;
  }

  if (process.platform === "win32" && typeof child.pid === "number") {
    spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" });
    return;
  }

  if (typeof child.pid === "number") {
    for (const pid of collectDescendants(child.pid)) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // 进程可能已先退出，忽略
      }
    }
  }

  child.kill("SIGKILL");
}

function copyUserDataTemplate(template: string, target: string): void {
  const source = resolve(template);

  if (process.platform === "win32") {
    // /E 含空目录、/I 目标视为目录、/Q 静默、/H 含隐藏文件
    const result = spawnSync("xcopy", [source, target, "/E", "/I", "/Q", "/H", "/Y"], {
      stdio: "ignore",
    });

    if (result.status !== 0) {
      throw new Error(`复制 userData 模板失败：${source} -> ${target}`);
    }

    return;
  }

  if (process.platform === "darwin") {
    // 排除 Chromium 单实例锁文件（SingletonLock/Socket/Cookie 是指向旧进程的符号链接，带进去会让新实例误判已有实例）
    const rsync = spawnSync(
      "rsync",
      ["-a", "--exclude", "Singleton*", "--exclude", "Crashpad", `${source}/`, `${target}/`],
      { stdio: "ignore" },
    );

    if (rsync.status === 0) {
      return;
    }
  }

  const result = spawnSync("cp", ["-a", `${source}/.`, target], { stdio: "ignore" });

  if (result.status !== 0) {
    throw new Error(`复制 userData 模板失败：${source} -> ${target}`);
  }
}

// ---------------------------------------------------------------------------
// 页面定位
// ---------------------------------------------------------------------------

function matchesAny(url: string, hints: readonly string[]): boolean {
  return hints.some((hint) => url.includes(hint));
}

function isMainUiUrl(url: string): boolean {
  if (!url.startsWith("http")) {
    return false;
  }

  if (matchesAny(url, LOGIN_URL_HINTS)) {
    return false;
  }

  return matchesAny(url, MAIN_UI_URL_HINTS);
}

function isLoginUrl(url: string): boolean {
  return url.startsWith("http") && matchesAny(url, LOGIN_URL_HINTS);
}

async function waitForPage(
  context: BrowserContext,
  predicate: (url: string) => boolean,
  timeoutMs: number,
): Promise<Page | null> {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    const hit = context.pages().find((page) => !page.isClosed() && predicate(page.url()));

    if (hit) {
      return hit;
    }

    await delay(250);
  }

  return null;
}

// ---------------------------------------------------------------------------
// 主入口
// ---------------------------------------------------------------------------

export async function launchNavosApp(options: LaunchOptions = {}): Promise<NavosApp> {
  requireL5Layer();

  const executable = resolveExecutable();

  await assertNoRunningInstance(executable);

  const {
    extraArgs = [],
    readyTimeoutMs = 60_000,
    mainPageTimeoutMs = 60_000,
    // NAVOS_E2E_REAL_PROFILE=1：直接用本机真实的客户端数据启动（与手动使用一致）；默认复制模板到临时目录隔离
    isolateUserData = process.env.NAVOS_E2E_REAL_PROFILE !== "1",
    userDataTemplate = process.env.NAVOS_APP_USER_DATA_TEMPLATE?.trim() || undefined,
  } = options;

  const interactive = process.env.NAVOS_E2E_AUTH_MODE === 'interactive-desktop';
  if (interactive && (!process.env.NAVOS_WINDOWS_REPORT || isolateUserData || userDataTemplate || extraArgs.length || process.env.NAVOS_WINDOWS_TEST_DIR)) {
    throw new Error('统一登录不支持独立数据目录或额外启动参数，请使用新版 Windows 入口。');
  }
  const debugPort = await findFreePort();

  let userDataDir: string | undefined;

  if (isolateUserData) {
    userDataDir = mkdtempSync(join(tmpdir(), "navos-e2e-"));

    if (userDataTemplate) {
      copyUserDataTemplate(userDataTemplate, userDataDir);
    }
  }

  const args = [
    "--remote-debugging-address=127.0.0.1",
    `--remote-debugging-port=${debugPort}`,
    ...(userDataDir ? [`${userDataArgName()}=${userDataDir}`] : []),
    ...extraArgs,
  ];

  console.log(
    `[electron-app] 启动客户端：port=${debugPort} isolateUserData=${isolateUserData} ` +
      `userDataTemplate=${userDataTemplate ? "已配置" : "未配置"} extraArgs=${extraArgs.length}`,
  );

  // 可选：采集被测客户端（含 gateway 子进程）的 V8 覆盖率。NODE_V8_COVERAGE 只在进程「正常退出」时落盘，
  // 因此开启后 close() 会先 SIGTERM 等待优雅退出，超时才强杀进程树。
  const coverageDir = process.env.NAVOS_V8_COVERAGE_DIR?.trim() || undefined;
  const child = spawn(executable, args, {
    stdio: interactive ? "ignore" : ["ignore", "pipe", "pipe"],
    windowsHide: false,
    env: coverageDir ? { ...process.env, NODE_V8_COVERAGE: coverageDir } : process.env,
  });

  child.stdout?.on("data", (chunk: Buffer) => {
    process.stdout.write(`[navos-stdout] ${chunk.toString()}`);
  });
  child.stderr?.on("data", (chunk: Buffer) => {
    process.stderr.write(`[navos-stderr] ${chunk.toString()}`);
  });

  let exitInfo: string | null = null;

  child.once("exit", (code, signal) => {
    exitInfo = `code=${code} signal=${signal}`;
  });

  const cleanupOnFailure = (): void => {
    if (!interactive) killProcessTree(child);
    else child.unref();

    if (userDataDir) {
      rmSync(userDataDir, { recursive: true, force: true });
    }
  };

  let browser: Browser;
  let proxy: CdpFilterProxy | undefined;

  try {
    await waitForDebugEndpoint(debugPort, readyTimeoutMs);

    // 暂扣空白窗口，真正的主界面有地址或标题后再交给 Playwright。
    if (shouldHideBlankPages()) {
      proxy = await startCdpFilterProxy(debugPort);
      console.log(`[electron-app] CDP 过滤代理已启用：port=${proxy.port}（隐藏空白 page target）`);
    }

    browser = await chromium.connectOverCDP(proxy?.endpoint ?? `http://127.0.0.1:${debugPort}`);
    if (interactive) {
      console.log(`[桌面] 客户端连接成功，暂扣空白窗口 ${proxy?.hiddenCount() ?? 0} 个，等待主界面。`);
    }
  } catch (error) {
    const held = proxy?.hiddenCount() ?? 0;
    await proxy?.close();
    cleanupOnFailure();

    const suffix = exitInfo === null ? "" : `（客户端已退出：${exitInfo}）`;

    const message = error instanceof Error ? error.message : String(error);
    if (interactive && /connectOverCDP.*Timeout/i.test(message)) {
      throw new Error(`启动阶段：${message.includes('<ws connected>') ? '本地连接已建立，但客户端窗口初始化超时' : '等待客户端自动化连接超时'}（暂扣空白窗口 ${held} 个）。尚未进入用例执行。\n${message}${suffix}`);
    }
    throw new Error(`${message}${suffix}`);
  }

  const context = browser.contexts()[0];

  if (!context) {
    await browser.close();
    await proxy?.close();
    cleanupOnFailure();
    throw new Error("CDP 已连接但未发现任何 BrowserContext，客户端可能尚未创建窗口");
  }

  let closed = false;

  const app: NavosApp = {
    process: child,
    browser,
    context,
    userDataDir,
    debugPort,

    async mainPage(timeoutMs = interactive ? 300_000 : mainPageTimeoutMs): Promise<Page> {
      const page = await waitForPage(context, isMainUiUrl, timeoutMs);

      if (!page) {
        if (interactive) throw new Error('未找到 Navos 主界面，请先从托盘退出全部 Navos 窗口再重试。');
        const urls = context.pages().map((item) => item.url()).join(", ");

        throw new Error(`未找到 Navos 主界面页面（${timeoutMs}ms）。当前页面：${urls || "无"}`);
      }

      return page;
    },

    async loginPage(timeoutMs = 15_000): Promise<Page | null> {
      return waitForPage(context, isLoginUrl, timeoutMs);
    },

    async close(): Promise<void> {
      if (closed) {
        return;
      }

      closed = true;

      if (interactive && child.exitCode === null && child.signalCode === null) {
        // The default profile must be shut down gracefully, never forcibly terminated.
        const gone = new Promise<void>((done) => child.once('exit', () => done()));
        const session = await browser.newBrowserCDPSession().catch(() => null);
        if (session) await Promise.race([session.send('Browser.close').catch(() => {}),delay(2000)]);
        await Promise.race([gone,delay(4500)]);
      }
      try {
        await browser.close();
      } catch {
        // CDP 连接可能已随进程退出而断开，忽略
      }

      await proxy?.close();

      if (coverageDir && child.exitCode === null && child.signalCode === null) {
        const exited = new Promise<void>((done) => child.once("exit", () => done()));

        child.kill("SIGTERM");
        await Promise.race([exited, delay(20_000)]);
        // gateway 子进程在主进程退出后还需要几秒把覆盖率写盘
        await delay(5_000);
      }

      if (interactive) {
        child.unref();
        if (child.exitCode === null && child.signalCode === null) console.warn('[桌面] Navos 仍在运行，请从系统托盘退出后再启动下一轮。');
      } else killProcessTree(child);
      await delay(500);

      if (userDataDir) {
        rmSync(userDataDir, { recursive: true, force: true });
      }
    },
  };

  return app;
}
