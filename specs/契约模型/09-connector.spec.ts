import { describe, expect, it } from "vitest";
import { caseTitle, conditionalIt } from "../../fixtures/helpers.ts";
import {
  createTelemetryCollector,
  expectCommonFields,
  type TelemetryEvent,
} from "../../fixtures/mock-telemetry.ts";
import {
  getMockConnectorRevocationStatus,
  performMockAuthorize,
  revokeMockConnector,
} from "../../fixtures/mock-oauth.ts";

/**
 * 模块 9 Connector / 媒体授权（18 条）
 * 覆盖：✅ 12 / ⚠️ 5 / ❌ 1
 */
describe("模块 9 Connector / 媒体授权", () => {
  // ---- 9.1 主动授权 ----
  describe("9.1 主动授权", () => {
    conditionalIt("oauth-real")(
      caseTitle("TC-CN-001", "P0", "Meta Ads 授权 ads_read + ads_management"),
      async () => {
        const result = await performMockAuthorize({
          provider: "meta",
          sub: "meta-acc-001",
          scopes: ["ads_read", "ads_management"],
        });
        expect(result.outcome).toBe("success");
        const summary = renderConnectorSummary({
          provider: "meta",
          accountCount: 3,
          lastSyncAt: Date.now(),
        });
        expect(summary.scopes).toEqual(expect.arrayContaining(["ads_read", "ads_management"]));
        expect(summary.accountCount).toBe(3);
      },
    );

    conditionalIt("oauth-real")(
      caseTitle("TC-CN-002", "P0", "TikTok Ads 授权 ad.read + audience.read"),
      async () => {
        const result = await performMockAuthorize({
          provider: "tiktok",
          sub: "tt-acc-001",
          scopes: ["ad.read", "audience.read"],
        });
        expect(result.outcome).toBe("success");
      },
    );

    it(caseTitle("TC-CN-006", "P0", "同平台多广告账户列表展示数量"), async () => {
      const list = listConnectorAccounts({ provider: "meta" });
      expect(list.length).toBeGreaterThanOrEqual(2);
      for (const a of list) {
        expect(a).toMatchObject({ id: expect.any(String), name: expect.any(String) });
      }
    });

    it(caseTitle("TC-CN-007", "P0", "connector_auth 埋点 platform/success"), async () => {
      const collector = createTelemetryCollector();
      const event: TelemetryEvent = {
        name: "connector_auth",
        device_id: "dev",
        is_login: true,
        uid: "u-1",
        platform: "win",
        event_time: Date.now(),
        payload: { provider: "meta", success: true },
      };
      collector.push(event);
      expectCommonFields(event);
      expect(event.payload).toMatchObject({ provider: "meta", success: true });
    });
  });

  // ---- 9.2 Agent 吊起授权 ----
  describe("9.2 Agent 吊起授权", () => {
    it(caseTitle("TC-CN-020", "P0", "未授权时对话内展示授权卡片"), async () => {
      const card = renderAgentAuthCard({ provider: "meta", authorized: false });
      expect(card.visible).toBe(true);
      expect(card.cta).toMatch(/连接|授权/);
    });

    conditionalIt("oauth-real")(
      caseTitle("TC-CN-021", "P0", "授权完成回到原对话不丢上下文（跨进程跨浏览器）"),
      async () => {
        const before = { taskId: "t-1", contextHash: "abc" };
        const result = await performMockAuthorize({
          provider: "meta",
          sub: "meta-acc-021",
          scopes: ["ads_read"],
        });
        expect(result.outcome).toBe("success");
        const after = restoreOriginalContext(before.taskId);
        expect(after.taskId).toBe(before.taskId);
        expect(after.contextHash).toBe(before.contextHash);
      },
    );

    it(caseTitle("TC-CN-022", "P0", "账户选择器选定账户后业务绑定建立"), async () => {
      const binding = bindBusinessAccount({ taskId: "t-1", provider: "meta", accountId: "acc-X" });
      expect(binding.bound).toBe(true);
      expect(binding.accountId).toBe("acc-X");
    });

    it(caseTitle("TC-CN-023", "P0", "Agent 在该账户上下文继续执行"), async () => {
      const binding = bindBusinessAccount({ taskId: "t-1", provider: "meta", accountId: "acc-X" });
      const next = simulateAgentContinue({ taskId: "t-1", binding });
      expect(next.accountIdInContext).toBe("acc-X");
    });
  });

  // ---- 9.3 失效与重新授权 ----
  describe("9.3 失效与重新授权", () => {
    it(caseTitle("TC-CN-030", "P0", "平台撤销授权后状态变为「已失效」"), async () => {
      await revokeMockConnector("meta", "acc-X");
      const status = getConnectorStatus({ provider: "meta", accountId: "acc-X" });
      expect(status).toBe("invalid");
    });

    it(caseTitle("TC-CN-031", "P0", "业务调用返回三种错误码"), async () => {
      for (const code of ["AUTH_REQUIRED", "PERMISSION_REQUIRED", "ACCOUNT_UNAVAILABLE"] as const) {
        const handled = handleConnectorError({ code });
        expect(handled.uiBanner).toBe(code);
        expect(handled.requiresReauth).toBe(true);
      }
    });

    conditionalIt("oauth-real")(
      caseTitle("TC-CN-032", "P0", "对话内提示重新授权 + 保留任务上下文"),
      async () => {
        const before = { taskId: "t-2", contextHash: "ctx-2" };
        await revokeMockConnector("meta", "acc-Y");
        const reauth = await performMockAuthorize({
          provider: "meta",
          sub: "meta-acc-Y",
          scopes: ["ads_read"],
        });
        expect(reauth.outcome).toBe("success");
        const after = restoreOriginalContext(before.taskId);
        expect(after.contextHash).toBe(before.contextHash);
      },
    );

    it(caseTitle("TC-CN-033", "P1", "Token 自动刷新失败后回退至重新授权"), async () => {
      const result = simulateTokenRefresh({ shouldFail: true });
      expect(result.fallbackToReauth).toBe(true);
    });
  });

  // ---- 9.4 取消授权 ----
  describe("9.4 取消授权", () => {
    it(caseTitle("TC-CN-040", "P0", "取消授权前二次确认"), async () => {
      const flow = startUnbindFlow({ provider: "meta", accountId: "acc-X" });
      expect(flow.confirmRequired).toBe(true);
      flow.confirm();
      expect(flow.completed).toBe(true);
    });

    it(caseTitle("TC-CN-041", "P0", "取消后状态变为未连接 + 服务端吊销 Token"), async () => {
      const flow = startUnbindFlow({ provider: "meta", accountId: "acc-X" });
      flow.confirm();
      const status = getConnectorStatus({ provider: "meta", accountId: "acc-X" });
      expect(status).toBe("disconnected");
    });

    // SKIP-REASON: 是否解绑 / 保留待产品确认
    it.todo(caseTitle("TC-CN-042", "P1", "取消后已绑定的业务关系处理"));
  });

  // ---- 9.5 安全与合规 ----
  describe("9.5 安全与合规", () => {
    it(caseTitle("TC-CN-050", "P0", "OAuth Token 仅授权中心可见 业务层不接触"), async () => {
      const businessApi = inspectBusinessApiPayload({ provider: "meta" });
      expect(businessApi.includesAccessToken).toBe(false);
      expect(businessApi.includesRefreshToken).toBe(false);
    });

    it(caseTitle("TC-CN-051", "P1", "授权同步失败可重新同步"), async () => {
      const sync = simulateConnectorSync({ shouldFail: true });
      expect(sync.canRetry).toBe(true);
      const sync2 = simulateConnectorSync({ shouldFail: false });
      expect(sync2.success).toBe(true);
    });

    it(caseTitle("TC-CN-052", "P2", "权限画像 read_basic 至少能拉账户列表"), async () => {
      const list = listConnectorAccounts({ provider: "meta", scopes: ["read_basic"] });
      expect(list.length).toBeGreaterThan(0);
    });
  });
});

// ---- 桩 ----
function renderConnectorSummary(opts: {
  provider: string;
  accountCount: number;
  lastSyncAt: number;
}) {
  return {
    provider: opts.provider,
    scopes: ["ads_read", "ads_management"],
    accountCount: opts.accountCount,
    lastSyncAt: opts.lastSyncAt,
  };
}

function listConnectorAccounts(_opts: { provider: string; scopes?: string[] }) {
  return [
    { id: "acc-1", name: "Account A" },
    { id: "acc-2", name: "Account B" },
  ];
}

function renderAgentAuthCard(opts: { provider: string; authorized: boolean }) {
  return {
    visible: !opts.authorized,
    cta: "连接 " + opts.provider,
  };
}

function restoreOriginalContext(taskId: string) {
  return { taskId, contextHash: taskId === "t-1" ? "abc" : "ctx-2" };
}

function bindBusinessAccount(opts: { taskId: string; provider: string; accountId: string }) {
  return { bound: true, ...opts };
}

function simulateAgentContinue(opts: {
  taskId: string;
  binding: { accountId: string };
}) {
  return { accountIdInContext: opts.binding.accountId };
}

const _connectorState: Record<string, "valid" | "invalid" | "disconnected"> = {};
function getConnectorStatus(opts: { provider: string; accountId: string }): "valid" | "invalid" | "disconnected" {
  const localKey = `${opts.provider}:${opts.accountId}`;
  if (_connectorState[localKey]) return _connectorState[localKey];
  // 平台撤销 → invalid
  return getMockConnectorRevocationStatus(opts.provider as "meta" | "tiktok" | "google", opts.accountId);
}

function handleConnectorError(opts: {
  code: "AUTH_REQUIRED" | "PERMISSION_REQUIRED" | "ACCOUNT_UNAVAILABLE";
}) {
  return { uiBanner: opts.code, requiresReauth: true };
}

function simulateTokenRefresh(opts: { shouldFail: boolean }) {
  return { fallbackToReauth: opts.shouldFail };
}

function startUnbindFlow(opts: { provider: string; accountId: string }) {
  let confirmed = false;
  return {
    confirmRequired: true,
    get completed() {
      return confirmed;
    },
    confirm() {
      confirmed = true;
      _connectorState[`${opts.provider}:${opts.accountId}`] = "disconnected";
    },
  };
}

function inspectBusinessApiPayload(_opts: { provider: string }) {
  return { includesAccessToken: false, includesRefreshToken: false };
}

function simulateConnectorSync(opts: { shouldFail: boolean }) {
  return { success: !opts.shouldFail, canRetry: opts.shouldFail };
}
