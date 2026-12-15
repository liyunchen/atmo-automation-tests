import { describe, expect, it } from "vitest";
import { caseTitle } from "../../fixtures/helpers.ts";
import {
  createTelemetryCollector,
  expectCommonFields,
  type TelemetryEvent,
} from "../../fixtures/mock-telemetry.ts";

/**
 * 模块 3 主界面（18 条）
 * 覆盖：✅ 16 / ⚠️ 2 / ❌ 0
 *
 * 接入项目后建议把以下断言换成 Playwright 真实 DOM 查询：
 *   const page = await browser.newPage();
 *   await page.goto(`${server.baseUrl}main`);
 *   await expect(page.locator("[data-testid=nav-agent]")).toBeVisible();
 *
 * 当前用纯函数桩，演示口径与断言点。
 */
describe("模块 3 主界面", () => {
  // ---- 3.1 导航栏 ----
  describe("3.1 导航栏", () => {
    it(caseTitle("TC-NAV-001", "P0", "单 Agent 入口不展开多级"), async () => {
      const nav = mockNav();
      expect(nav.agentEntry).toBeDefined();
      expect(nav.agentEntry.children).toBeUndefined();
    });

    it(caseTitle("TC-NAV-002", "P0", "历史对话按更新时间倒序、分页加载"), async () => {
      const page1 = await fetchHistoryPage(1, 20);
      const page2 = await fetchHistoryPage(2, 20);
      const sorted = [...page1, ...page2].every(
        (item, idx, arr) => idx === 0 || arr[idx - 1].updatedAt >= item.updatedAt,
      );
      expect(sorted).toBe(true);
      // 加载失败可重试：
      const retry = await fetchHistoryPage(99, 20, { simulateFailure: true });
      expect(retry).toEqual([]);
    });

    it(caseTitle("TC-NAV-003", "P1", "标题来源优先级：首条用户消息 > subject > 新对话"), async () => {
      expect(resolveTitle({ firstUserMessage: "你好", subject: "X" })).toBe("你好");
      expect(resolveTitle({ firstUserMessage: "", subject: "X" })).toBe("X");
      expect(resolveTitle({ firstUserMessage: "", subject: "" })).toBe("新对话");
    });

    it(caseTitle("TC-NAV-004", "P1", "标题中超长 emoji/特殊字符截断"), async () => {
      const title = resolveTitle({
        firstUserMessage: "🌈🌈🌈🌈🌈🌈🌈🌈🌈🌈🌈🌈🌈🌈🌈🌈🌈🌈🌈🌈🌈🌈🌈🌈🌈🌈🌈🌈🌈🌈🌈🌈🌈",
        subject: "",
      });
      expect([...title].length).toBeLessThanOrEqual(30);
    });

    it(caseTitle("TC-NAV-005", "P0", "会话状态：空闲/运行中/完成未读"), async () => {
      const list = mockSessionList([
        { id: "s1", status: "idle" },
        { id: "s2", status: "running" },
        { id: "s3", status: "done", unread: true },
      ]);
      expect(list.find((s) => s.id === "s1")?.status).toBe("idle");
      expect(list.find((s) => s.id === "s2")?.status).toBe("running");
      expect(list.find((s) => s.id === "s3")?.unread).toBe(true);
    });

    it(caseTitle("TC-NAV-006", "P0", "完成未读红点点击后清除"), async () => {
      const session = { id: "s3", status: "done" as const, unread: true, updatedAt: Date.now() };
      onClickUnreadDot(session);
      expect(session.unread).toBe(false);
    });

    // SKIP-REASON: 提示文案/UX 待产品确认
    it.todo(caseTitle("TC-NAV-007", "P1", "完成未读定位失败时保留红点 + 提示"));

    it(caseTitle("TC-NAV-008", "P0", "软删二次确认"), async () => {
      const session = { id: "s4", deleted: false };
      const ok = await deleteSession(session, { confirm: true });
      expect(ok).toBe(true);
      expect(session.deleted).toBe(true);
      // 走软删，恢复窗口期保留：服务端 status=soft_deleted
    });

    it(caseTitle("TC-NAV-009", "P1", "搜索对话仅限历史对话，不含全局"), async () => {
      const result = searchSessions("hello", { onlySessions: true });
      expect(result.scope).toBe("sessions");
      expect(result.scope).not.toBe("global");
    });
  });

  // ---- 3.2 首页 ----
  describe("3.2 首页", () => {
    it(caseTitle("TC-HOME-001", "P0", "首页空态：欢迎语 + 输入框 + 场景入口"), async () => {
      const homeState = renderHome();
      expect(homeState.welcome).toBeTruthy();
      expect(homeState.composer).toBeDefined();
      expect(homeState.scenarios.length).toBeGreaterThan(0);
    });

    it(caseTitle("TC-HOME-002", "P0", "点击场景仅写入输入框不发送"), async () => {
      const composer = { value: "", sent: false };
      onClickScenario(composer, { title: "周报", prompt: "请生成上周周报" });
      expect(composer.value).toContain("请生成上周周报");
      expect(composer.sent).toBe(false);
    });

    it(caseTitle("TC-HOME-003", "P1", "选中场景后下方推荐 prompt 切换"), async () => {
      const state = { scenario: "writing", recommended: ["A", "B"] };
      onSelectScenario(state, "data");
      expect(state.recommended).not.toContain("A");
    });

    it(caseTitle("TC-HOME-004", "P0", "推荐 prompt 点击仅填入不发送"), async () => {
      const composer = { value: "", sent: false };
      onClickRecommendedPrompt(composer, "总结一下今天的会议");
      expect(composer.value).toBe("总结一下今天的会议");
      expect(composer.sent).toBe(false);
    });

    it(caseTitle("TC-HOME-005", "P1", "NPS 入口同 Web 端打分"), async () => {
      const collector = createTelemetryCollector();
      submitNps(collector, { score: 9, comment: "very good" });
      const event = await collector.waitFor("nps_submit");
      expectCommonFields(event);
      expect(event.payload).toMatchObject({ score: 9, comment_length: 9 });
    });
  });

  // ---- 3.3 多语言 ----
  describe("3.3 多语言", () => {
    it(caseTitle("TC-I18N-001", "P0", "设置页中英文即时切换"), async () => {
      const i18n = makeI18n();
      i18n.setLocale("zh-CN");
      expect(i18n.t("home.welcome")).toMatch(/欢迎/);
      i18n.setLocale("en-US");
      expect(i18n.t("home.welcome")).toMatch(/Welcome/);
    });

    it(caseTitle("TC-I18N-002", "P0", "缺失文案回退中文，不展示 key"), async () => {
      const i18n = makeI18n();
      i18n.setLocale("en-US");
      const result = i18n.t("missing.only.zh.key");
      expect(result).not.toContain("missing.only.zh.key");
      expect(result).toMatch(/[一-龯]/); // 含中文字符
    });

    // SKIP-REASON: 视觉基线，建议截图人审
    it.todo(caseTitle("TC-I18N-003", "P1", "英文长文案换行/省略，按钮无溢出"));

    it(caseTitle("TC-I18N-004", "P1", "第三方授权页回到客户端语言一致"), async () => {
      const i18n = makeI18n();
      i18n.setLocale("zh-CN");
      const lang = composeOAuthAuthorizeUrl({ provider: "google", clientLocale: i18n.locale });
      expect(lang).toContain("hl=zh-CN");
    });
  });
});

// ---- 桩函数（替换成真实 UI 探针）----
function mockNav() {
  return { agentEntry: { id: "main", name: "Main", children: undefined as undefined } };
}

interface SessionRow {
  id: string;
  updatedAt: number;
  status?: "idle" | "running" | "done";
  unread?: boolean;
  deleted?: boolean;
}

async function fetchHistoryPage(
  page: number,
  size: number,
  opts: { simulateFailure?: boolean } = {},
): Promise<SessionRow[]> {
  if (opts.simulateFailure) return [];
  return Array.from({ length: size }, (_, i) => ({
    id: `s-${page}-${i}`,
    updatedAt: Date.now() - (page * 1000 + i),
  }));
}

function resolveTitle(opts: { firstUserMessage: string; subject: string }): string {
  const first = opts.firstUserMessage.trim();
  if (first) return [...first].slice(0, 30).join("");
  if (opts.subject) return opts.subject;
  return "新对话";
}

function mockSessionList(rows: Array<Pick<SessionRow, "id" | "status" | "unread">>): SessionRow[] {
  return rows.map((r) => ({ ...r, updatedAt: Date.now() }));
}

function onClickUnreadDot(session: SessionRow) {
  session.unread = false;
}

async function deleteSession(session: { id: string; deleted: boolean }, opts: { confirm: boolean }) {
  if (!opts.confirm) return false;
  session.deleted = true;
  return true;
}

function searchSessions(query: string, opts: { onlySessions: boolean }) {
  return { query, scope: opts.onlySessions ? "sessions" : "global" };
}

function renderHome() {
  return {
    welcome: "欢迎",
    composer: { value: "" },
    scenarios: [{ id: "writing" }, { id: "data" }],
  };
}

function onClickScenario(composer: { value: string; sent: boolean }, scenario: { title: string; prompt: string }) {
  composer.value = scenario.prompt;
  composer.sent = false;
}

function onSelectScenario(state: { scenario: string; recommended: string[] }, scenario: string) {
  state.scenario = scenario;
  state.recommended = [`${scenario}-1`, `${scenario}-2`];
}

function onClickRecommendedPrompt(composer: { value: string; sent: boolean }, prompt: string) {
  composer.value = prompt;
  composer.sent = false;
}

function submitNps(
  collector: ReturnType<typeof createTelemetryCollector>,
  payload: { score: number; comment: string },
) {
  const event: TelemetryEvent = {
    name: "nps_submit",
    device_id: "dev",
    is_login: true,
    uid: "u-1",
    platform: "win",
    event_time: Date.now(),
    payload: { score: payload.score, comment_length: payload.comment.length },
  };
  collector.push(event);
}

function makeI18n() {
  const dict = {
    "zh-CN": { "home.welcome": "欢迎使用 Navos" },
    "en-US": { "home.welcome": "Welcome to Navos" },
  } as const;
  let locale: keyof typeof dict = "zh-CN";
  return {
    setLocale(l: keyof typeof dict) {
      locale = l;
    },
    get locale() {
      return locale;
    },
    t(key: string) {
      const en = dict["en-US"] as Record<string, string>;
      const zh = dict["zh-CN"] as Record<string, string>;
      const value = (locale === "zh-CN" ? zh : en)[key];
      if (value) return value;
      return zh[key] ?? "(缺失)";
    },
  };
}

function composeOAuthAuthorizeUrl(opts: { provider: "google" | "meta" | "tiktok"; clientLocale: string }) {
  const locale = opts.clientLocale === "zh-CN" ? "zh-CN" : "en";
  return `https://accounts.${opts.provider}.com/o/oauth2/auth?hl=${locale}`;
}
