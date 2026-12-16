/**
 * L5 登录态适配器
 *
 * 设计目的：把「怎么拿到登录态」与「登录后测什么」彻底解耦。
 * 用例只依赖 AuthProvider 接口；开发交付一次性 ticket 能力后，
 * 只需切换 NAVOS_E2E_AUTH_MODE，用例代码零改动。
 *
 * 三种模式：
 *   reuse-profile  人工登录一次，复用整个 Electron userData 目录（当前唯一可无开发支持落地的模式）
 *   manual-inject  人工把测试账号 uid/token 注入主界面 localStorage（本机排障用，不进 CI）
 *   e2e-ticket     客户端消费一次性短效票据自建登录态（目标模式，待开发交付）
 *
 * 安全约束：
 *   - 任何模式都不得打印 ticket / token / Cookie 值，只报告「已配置 / 未配置」。
 *   - manual-inject 只允许指向非生产环境；ticket 必须短效且一次性。
 *   - 复用 profile 的结果不得视为覆盖了登录链路本身，报告需标注登录方式。
 */

import { existsSync } from "node:fs";
import { spawnSync } from 'node:child_process';
import { resolve } from "node:path";
import type { Page } from "playwright";

/** 主界面用户信息在 localStorage 中的实际键（StorageService scope 前缀 + UI） */
const USER_INFO_STORAGE_KEY = "aihubAigckeniuMain_UI";

/** 客户端侧写入的用户信息键，部分主进程逻辑会读取 */
const CLIENT_USER_INFO_KEY = "navos_userinfo";

export type AuthMode = "interactive-desktop" | "reuse-profile" | "manual-inject" | "e2e-ticket";

export interface AuthProvider {
  readonly mode: AuthMode;
  /** 是否可在无人值守的 CI 中使用 */
  readonly unattended: boolean;
  /** 供报告标注的登录方式说明 */
  readonly description: string;
  /** 启动前的配置校验；缺配置直接抛错，不做静默降级 */
  preflight(): void;
  /** 追加到 EXE 命令行的参数 */
  launchArgs(): string[];
  /** EXE 启动后、断言登录态前需要执行的动作 */
  afterLaunch(page: Page): Promise<void>;
  /** 断言登录态已真正建立 */
  assertLoggedIn(page: Page): Promise<void>;
}

export interface InjectedUserInfo {
  uid: string;
  token: string;
  nickname?: string;
}

// ---------------------------------------------------------------------------
// 共用断言：主界面出现已登录标识
// ---------------------------------------------------------------------------

/**
 * 判断登录态：优先读页面 localStorage 中的 token（与产品 isLogin 计算口径一致），
 * 再辅以 UI 元素可见性。UI 选择器待开发补齐 data-testid 后可收紧。
 */
async function waitForLoggedIn(page: Page, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastState = "unknown";

  while (Date.now() < deadline) {
    const state = await page.evaluate((key: string) => {
      try {
        const raw = window.localStorage.getItem(key);

        if (!raw) {
          return "no-entry";
        }

        const parsed = JSON.parse(raw) as { DATA?: { token?: unknown } };
        const token = parsed.DATA?.token;

        return typeof token === "string" && token.length > 0 ? "has-token" : "no-token";
      } catch {
        return "parse-error";
      }
    }, USER_INFO_STORAGE_KEY);

    lastState = state;

    if (state === "has-token") {
      return;
    }

    await new Promise((done) => setTimeout(done, 500));
  }

  throw new Error(
    `登录态未建立（${timeoutMs}ms），localStorage['${USER_INFO_STORAGE_KEY}'] 状态：${lastState}`,
  );
}

// ---------------------------------------------------------------------------
// 模式一：复用人工登录过的 userData 模板（当前可落地）
// ---------------------------------------------------------------------------

class ReuseProfileAuth implements AuthProvider {
  readonly mode = "reuse-profile" as const;
  readonly unattended = true;
  readonly description = process.platform === "darwin" && process.env.NAVOS_E2E_REAL_PROFILE === "1"
    ? "复用本机 Navos 已登录的默认目录（未覆盖登录链路本身）"
    : "复用人工登录一次后保存的 Electron userData 模板（未覆盖登录链路本身）";

  preflight(): void {
    // 与 launchNavosApp 的隔离开关保持一致，真实目录模式仍在启动后检查登录态。
    if (process.platform === "darwin" && process.env.NAVOS_E2E_REAL_PROFILE === "1") return;
    const template = process.env.NAVOS_APP_USER_DATA_TEMPLATE?.trim();

    if (!template) {
      throw new Error(
        "NAVOS_APP_USER_DATA_TEMPLATE 未配置：需要指向人工登录一次后另存的 Electron userData 模板目录",
      );
    }

    if (!existsSync(resolve(template))) {
      throw new Error("NAVOS_APP_USER_DATA_TEMPLATE 路径不存在");
    }
  }

  launchArgs(): string[] {
    // 模板目录由 launchNavosApp 通过 userDataTemplate 复制，无需额外命令行参数
    return [];
  }

  async afterLaunch(): Promise<void> {
    // 登录态随 profile 一起恢复，无需额外动作
  }

  async assertLoggedIn(page: Page): Promise<void> {
    await waitForLoggedIn(page, 60_000);
  }
}

// ---------------------------------------------------------------------------
// 模式二：人工注入 uid/token（仅本机排障）
// ---------------------------------------------------------------------------

class ManualInjectAuth implements AuthProvider {
  readonly mode = "manual-inject" as const;
  readonly unattended = false;
  readonly description = "人工提供测试账号 uid/token 并注入主界面 localStorage（仅本机排障，不进 CI）";

  private readUserInfo(): InjectedUserInfo {
    const uid = process.env.NAVOS_E2E_UID?.trim();
    const token = process.env.NAVOS_E2E_TOKEN?.trim();

    if (!uid || !token) {
      throw new Error("manual-inject 模式需要同时配置 NAVOS_E2E_UID 与 NAVOS_E2E_TOKEN");
    }

    return { uid, token, nickname: process.env.NAVOS_E2E_NICKNAME?.trim() || "UI自动化测试账号" };
  }

  preflight(): void {
    this.readUserInfo();

    if (process.env.CI === "true" || process.env.CI === "1") {
      throw new Error("manual-inject 模式禁止在 CI 中使用，请改用 e2e-ticket");
    }
  }

  launchArgs(): string[] {
    // 不通过命令行传 token：Windows 进程参数与日志会泄露凭证
    return [];
  }

  async afterLaunch(page: Page): Promise<void> {
    const userInfo = this.readUserInfo();

    await page.evaluate(
      (payload: { scopedKey: string; clientKey: string; userInfo: InjectedUserInfo }) => {
        const value = {
          uid: payload.userInfo.uid,
          open_id: payload.userInfo.uid,
          token: payload.userInfo.token,
          nickname: payload.userInfo.nickname,
        };

        window.localStorage.setItem(payload.scopedKey, JSON.stringify({ DATA: value }));
        window.localStorage.setItem(payload.clientKey, JSON.stringify(value));
      },
      { scopedKey: USER_INFO_STORAGE_KEY, clientKey: CLIENT_USER_INFO_KEY, userInfo },
    );

    // 产品在启动时从 localStorage 恢复 userInfo，注入后必须重载才会生效
    await page.reload({ waitUntil: "domcontentloaded" });
  }

  async assertLoggedIn(page: Page): Promise<void> {
    await waitForLoggedIn(page, 60_000);
  }
}

// ---------------------------------------------------------------------------
// 模式三：一次性 ticket（目标模式，待开发交付）
// ---------------------------------------------------------------------------

class E2ETicketAuth implements AuthProvider {
  readonly mode = "e2e-ticket" as const;
  readonly unattended = true;
  readonly description = "客户端消费一次性短效登录票据自建登录态（覆盖客户端登录态初始化链路）";

  /** ticket 参数名，开发定稿后可通过环境变量对齐，无需改代码 */
  private argName(): string {
    return process.env.NAVOS_E2E_AUTH_ARG?.trim() || "--e2e-auth-ticket";
  }

  private readTicket(): string {
    const ticket = process.env.NAVOS_E2E_AUTH_TICKET?.trim();

    if (!ticket) {
      throw new Error(
        "NAVOS_E2E_AUTH_TICKET 未配置：等待开发交付一次性登录票据能力" +
          "（见《L5 客户端可测性需求》第 1 项）",
      );
    }

    return ticket;
  }

  preflight(): void {
    this.readTicket();
  }

  launchArgs(): string[] {
    // 注意：命令行传参会出现在进程列表中，因此 ticket 必须是短效且一次性的，
    // 不能是长期有效 token。开发若改为文件或环境变量传递，这里同步调整。
    return [`${this.argName()}=${this.readTicket()}`];
  }

  async afterLaunch(): Promise<void> {
    // 客户端自行完成 Cookie / localStorage 写入与登录态初始化
  }

  async assertLoggedIn(page: Page): Promise<void> {
    await waitForLoggedIn(page, 90_000);
  }
}

// ---------------------------------------------------------------------------
// 工厂
// ---------------------------------------------------------------------------

function multipleNavosWindows(): boolean {
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    '$sid=(Get-Process -Id $PID).SessionId; $apps=@(Get-Process -Name navos -ErrorAction SilentlyContinue | Where-Object { $_.SessionId -eq $sid -and $_.MainWindowHandle -ne 0 }); if ($apps.Count -gt 1) { exit 12 }'],
    { windowsHide: true, stdio: 'ignore', timeout: 3000 });
  return result.status === 12;
}

const ACCOUNT_CONFIRM_SECONDS = 180;

/** 只有明确点“是”才继续。独立退出码避免把 PowerShell 启动失败或意外退出当作确认。 */
export function confirmTestAccount(): void {
  const command = `$ErrorActionPreference='Stop'
    $ui=New-Object -ComObject WScript.Shell
    $choice=$ui.Popup('请核对 Navos 左下角：当前账号是本次要使用的测试账号吗？选择“是”才开始。账号不符请选“否”。${ACCOUNT_CONFIRM_SECONDS} 秒后自动取消。',${ACCOUNT_CONFIRM_SECONDS},'Navos 桌面回归 · 确认测试账号',0x50124)
    if ($choice -eq 6) {exit 6}
    if ($choice -eq 7) {exit 7}
    if ($choice -eq -1) {exit 10}
    exit 11`;
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(command, 'utf16le').toString('base64')],
    { windowsHide: true, stdio: 'ignore', timeout: (ACCOUNT_CONFIRM_SECONDS + 10) * 1000 });
  if (!result.error && !result.signal && result.status === 6) return;
  if (!result.error && result.status === 7) throw new Error('未确认测试账号：已选择“否”，本轮已取消。');
  if ((!result.error && result.status === 10) || (result.error as NodeJS.ErrnoException)?.code === 'ETIMEDOUT')
    throw new Error(`未确认测试账号：等待 Windows 确认超时（${ACCOUNT_CONFIRM_SECONDS} 秒）。请在执行设备上保持桌面解锁，核对 Navos 左下角账号后选择“是”。`);
  throw new Error('未确认测试账号：Windows 确认框未能正常运行。请检查交互式桌面、PowerShell 和 Windows Script Host。');
}

// The signed-out client renders its normal sidebar underneath the login dialog.
export async function waitForDesktopLogin(page: Page, timeoutMs = 300_000, hasSecondWindow?: () => boolean): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  const login = page.getByText(/^(统一登录|登录并开始使用|请登录后查看|Sign in|Log in)$/i);
  const profile = page.locator('aside.left-sidebar .sidebar-bottom .user-profile').first();
  const home = page.locator('aside.left-sidebar .sidebar-nav .nav-item').filter({ hasText: /新对话|New chat/i }).first();
  let stableSince = 0;
  let prompted = false;
  let nextCheck = 0;
  let split = false;
  while (Date.now() < deadline) {
    if (page.isClosed()) throw new Error('等待登录时测试窗口已关闭，请重新启动测试。');
    const blocked = await login.evaluateAll(nodes => nodes.some(node => node.getClientRects().length > 0 && getComputedStyle(node).visibility !== 'hidden')).catch(() => true);
    if (blocked && !prompted) {
      console.log('[桌面] 正在等待人工登录：请点击 Navos 中的「统一登录」，完成登录后会自动继续。');
      prompted = true;
    }
    if (!blocked) split = false;
    if (blocked && hasSecondWindow && Date.now() >= nextCheck) {
      const duplicate = hasSecondWindow();
      if (duplicate && split) throw new Error('检测到两个独立 Navos 窗口，测试窗口仍停在登录页。请在已登录窗口核对测试账号，随后从托盘退出所有 Navos，再双击原入口。脚本不会操作另一个实例。');
      split = duplicate;
      nextCheck = Date.now() + 5000;
    }
    const label = !blocked && await profile.isVisible() ? (await profile.innerText({timeout: 800}).catch(() => '')).trim() : '';
    const ready = label && !/未登录|请登录|登录后|^登录$|^Sign in$|^Log in$/i.test(label)
      && await home.click({trial: true, timeout: 800}).then(() => true, () => false);
    if (!ready) stableSince = 0;
    else if (!stableSince) stableSince = Date.now();
    else if (Date.now() - stableSince >= 1000) return;
    await new Promise(resolve => setTimeout(resolve, 300));
  }
  throw new Error('登录超时：未确认登录弹窗已关闭、账号已显示且新对话可操作。请重新启动，点击「统一登录」并在 5 分钟内完成登录。');
}

const PROVIDERS: Record<AuthMode, () => AuthProvider> = {
  "interactive-desktop": () => ({
    mode: "interactive-desktop", unattended: false, description: "Windows 测试客户端内人工登录",
    preflight() {
      if (process.platform !== 'win32' || !process.env.NAVOS_WINDOWS_REPORT || !existsSync(process.env.NAVOS_WINDOWS_REPORT) || process.env.NAVOS_E2E_REAL_PROFILE !== '1' || process.env.NAVOS_WINDOWS_TEST_DIR || process.env.NAVOS_APP_USER_DATA_TEMPLATE)
        throw new Error('请从新版 Windows 桌面入口启动，统一登录需要使用 Navos 默认目录。');
    },
    launchArgs: () => [],
    async afterLaunch() { console.log('[桌面] 正在检查 Navos 登录状态。已登录时无需重复登录。'); },
    async assertLoggedIn(page) {
      await waitForDesktopLogin(page, 300_000, multipleNavosWindows);
      await page.bringToFront();
      const profile = page.locator('aside.left-sidebar .sidebar-bottom .user-profile').first();
      const account = (await profile.innerText({ timeout: 2000 })).trim();
      console.log(`[桌面] 登录页面检查通过，请在执行设备上核对 Navos 左下角账号，在 ${ACCOUNT_CONFIRM_SECONDS} 秒内通过置顶的 Windows 确认框选择“是”。`);
      confirmTestAccount();
      await waitForDesktopLogin(page, 6000, multipleNavosWindows);
      if (!account || account !== (await profile.innerText({ timeout: 2000 })).trim())
        throw new Error('未确认测试账号：确认期间登录账号显示已变化，请重新核对账号。');
    },
  }),
  "reuse-profile": () => new ReuseProfileAuth(),
  "manual-inject": () => new ManualInjectAuth(),
  "e2e-ticket": () => new E2ETicketAuth(),
};

export function resolveAuthMode(): AuthMode {
  const raw = (process.env.NAVOS_E2E_AUTH_MODE?.trim() || "reuse-profile") as AuthMode;

  if (!(raw in PROVIDERS)) {
    throw new Error(
      `未知 NAVOS_E2E_AUTH_MODE=${raw}，可选值：${Object.keys(PROVIDERS).join(" / ")}`,
    );
  }

  return raw;
}

export function createAuthProvider(mode: AuthMode = resolveAuthMode()): AuthProvider {
  const provider = PROVIDERS[mode]();

  console.log(`[auth-provider] 登录方式：${provider.mode}（${provider.description}）`);

  return provider;
}

/** 供报告与门禁使用：当前登录方式是否可计入「登录链路已覆盖」 */
export function coversLoginFlow(mode: AuthMode): boolean {
  return mode === "e2e-ticket";
}
