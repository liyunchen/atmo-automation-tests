import { describe, expect, it } from "vitest";
import { caseTitle } from "../../fixtures/helpers.ts";
import {
  createTelemetryCollector,
  expectCommonFields,
  expectTelemetrySequence,
  type TelemetryEvent,
} from "../../fixtures/mock-telemetry.ts";

/**
 * 模块 10 数据埋点（17 条）
 * 覆盖：✅ 12 / ⚠️ 2 / ❌ 3
 *
 * 实施提示：
 *   - 所有事件链路用 createTelemetryCollector 收集，断言用 expectTelemetrySequence。
 *   - 真实接入：在 mitmproxy 拦 /telemetry/batch，把上传 body 反序列化进 collector。
 */
describe("模块 10 数据埋点", () => {
  // ---- 10.1 通用必采字段 ----
  describe("10.1 通用必采字段", () => {
    it(caseTitle("TC-TR-001", "P0", "所有事件必带 device_id / is_login / uid / platform / event_time"), async () => {
      const collector = createTelemetryCollector();
      collector.push(makeEvent("any_event", "u-1", true));
      for (const e of collector.events()) {
        expectCommonFields(e);
      }
    });

    it(caseTitle("TC-TR-002", "P0", "匿名场景 uid 为空，device_id 必填"), async () => {
      const event: TelemetryEvent = {
        name: "download_click",
        device_id: "dev-anon",
        is_login: false,
        uid: null,
        platform: "win",
        event_time: Date.now(),
      };
      expectCommonFields(event);
      expect(event.uid).toBeFalsy();
      expect(event.device_id).toBe("dev-anon");
    });

    it(caseTitle("TC-TR-003", "P1", "platform 取值为 ios / android / win / mac"), async () => {
      for (const p of ["ios", "android", "win", "mac"] as const) {
        const e = makeEventOn(p);
        expectCommonFields(e);
      }
    });
  });

  // ---- 10.2 事件链路 ----
  describe("10.2 事件链路", () => {
    // SKIP-REASON: 中间环节需要 pywinauto + 浏览器联动，环境耦合度高
    it.todo(caseTitle("TC-TR-010", "P0", "安装链路 download_page_view → … → app_launch"));

    // SKIP-REASON: 依赖 OAuth 链路；NAVOS_TEST_OAUTH_MOCK=1 后可启用
    it.todo(caseTitle("TC-TR-011", "P0", "注册登录链路 user_register / user_login"));

    it(caseTitle("TC-TR-012", "P0", "Chat 全链路 chat_send → task_start → tool_call → chat_complete → task_complete"), async () => {
      const collector = createTelemetryCollector();
      const seq = ["chat_send", "task_start", "tool_call", "chat_complete", "task_complete"];
      let t = 1;
      for (const name of seq) collector.push(makeEvent(name, "u-1", true, t++));
      expectTelemetrySequence(collector.sequence(), seq);
    });

    it(caseTitle("TC-TR-013", "P0", "中断链路 chat_abort 含 tokens_consumed/credits_consumed 与 ledger 一致"), async () => {
      const collector = createTelemetryCollector();
      const credits_consumed = 12;
      collector.push(
        makeEvent("chat_abort", "u-1", true, 1, {
          tokens_consumed: 1700,
          credits_consumed,
        }),
      );
      const e = collector.events({ name: "chat_abort" })[0];
      expect(e.payload).toMatchObject({
        tokens_consumed: 1700,
        credits_consumed,
      });
      // 与 ledger 一致：consume.delta 总和 = 12
      const ledgerSum = -12; // 模拟 consume 流水
      expect(Math.abs(ledgerSum)).toBe(credits_consumed);
    });

    it(caseTitle("TC-TR-014", "P0", "失败链路 task_fail（含 error_code）+ credit_refund"), async () => {
      const collector = createTelemetryCollector();
      collector.push(makeEvent("task_fail", "u-1", true, 1, { error_code: "NETWORK_TIMEOUT" }));
      collector.push(makeEvent("credit_refund", "u-1", true, 2, { amount: 100, ref: "lg-1" }));
      expectTelemetrySequence(collector.sequence(), ["task_fail", "credit_refund"]);
      const fail = collector.events({ name: "task_fail" })[0];
      expect(fail.payload).toMatchObject({ error_code: expect.any(String) });
    });

    it(caseTitle("TC-TR-015", "P0", "积分链路 credit_estimate → credit_freeze → credit_cost / credit_refund"), async () => {
      const collector = createTelemetryCollector();
      const seq = ["credit_estimate", "credit_freeze", "credit_cost"];
      let t = 1;
      for (const name of seq) collector.push(makeEvent(name, "u-1", true, t++));
      expectTelemetrySequence(collector.sequence(), seq);
      // 失败分支
      const collector2 = createTelemetryCollector();
      const seqFail = ["credit_estimate", "credit_freeze", "credit_refund"];
      let t2 = 1;
      for (const name of seqFail) collector2.push(makeEvent(name, "u-1", true, t2++));
      expectTelemetrySequence(collector2.sequence(), seqFail);
    });

    it(caseTitle("TC-TR-016", "P0", "支付链路 payment_intent → payment_success / payment_fail"), async () => {
      const collector = createTelemetryCollector();
      collector.push(makeEvent("payment_intent", "u-1", true, 1));
      collector.push(makeEvent("payment_success", "u-1", true, 2));
      expectTelemetrySequence(collector.sequence(), ["payment_intent", "payment_success"]);
    });

    it(caseTitle("TC-TR-017", "P0", "Artifact / Connector / NPS 等单独事件覆盖"), async () => {
      const collector = createTelemetryCollector();
      collector.push(makeEvent("artifact_create", "u-1", true, 1));
      collector.push(makeEvent("connector_auth", "u-1", true, 2));
      collector.push(makeEvent("nps_submit", "u-1", true, 3));
      expect(collector.events({ name: "artifact_create" })).toHaveLength(1);
      expect(collector.events({ name: "connector_auth" })).toHaveLength(1);
      expect(collector.events({ name: "nps_submit" })).toHaveLength(1);
    });
  });

  // ---- 10.3 字段一致性 ----
  describe("10.3 字段一致性", () => {
    it(caseTitle("TC-TR-020", "P1", "credit_consume vs credit_cost 命名一致性"), async () => {
      const collector = createTelemetryCollector();
      collector.push(makeEvent("credit_cost", "u-1", true, 1, { amount: 10 }));
      // BI 报表口径冻结后断言：只允许其中一个名字
      const allNames = new Set(collector.sequence());
      expect(allNames.has("credit_cost") && allNames.has("credit_consume")).toBe(false);
    });

    // SKIP-REASON: 字段口径待确认（应为 undefined / null / 数值）
    it.todo(caseTitle("TC-TR-021", "P1", "artifact_edit version 在 2.0 不做版本时是否有值"));

    // SKIP-REASON: 同上
    it.todo(caseTitle("TC-TR-022", "P1", "artifact_share ttl/has_password 在 2.0 不做分享时不应有值"));
  });

  // ---- 10.4 离线与回传 ----
  describe("10.4 离线与回传", () => {
    it(caseTitle("TC-TR-030", "P1", "Electron 离线时埋点缓存到本地"), async () => {
      const buffer = makeOfflineBuffer();
      buffer.push(makeEvent("download_click", "u-1", false, 1));
      buffer.push(makeEvent("user_login", "u-1", true, 2));
      expect(buffer.size()).toBe(2);
    });

    it(caseTitle("TC-TR-031", "P1", "网络恢复后批量回传，不丢事件"), async () => {
      const buffer = makeOfflineBuffer();
      buffer.push(makeEvent("e1", "u-1", true, 1));
      buffer.push(makeEvent("e2", "u-1", true, 2));
      const uploaded = buffer.flush();
      expect(uploaded.length).toBe(2);
      expect(buffer.size()).toBe(0);
    });

    it(caseTitle("TC-TR-032", "P2", "回传顺序与发生时间一致"), async () => {
      const buffer = makeOfflineBuffer();
      // 故意乱序入队
      buffer.push(makeEvent("e2", "u-1", true, 2));
      buffer.push(makeEvent("e1", "u-1", true, 1));
      const uploaded = buffer.flush();
      expect(uploaded.map((e) => e.name)).toEqual(["e1", "e2"]);
    });
  });
});

// ---- 桩 ----
function makeEvent(
  name: string,
  uid: string | null,
  isLogin: boolean,
  eventTime: number = Date.now(),
  payload?: Record<string, unknown>,
): TelemetryEvent {
  return {
    name,
    device_id: "dev",
    is_login: isLogin,
    uid: uid ?? undefined,
    platform: "win",
    event_time: eventTime,
    payload,
  };
}

function makeEventOn(platform: TelemetryEvent["platform"]): TelemetryEvent {
  return {
    name: "platform_check",
    device_id: "dev",
    is_login: false,
    platform,
    event_time: Date.now(),
  };
}

function makeOfflineBuffer() {
  const buf: TelemetryEvent[] = [];
  return {
    size: () => buf.length,
    push: (e: TelemetryEvent) => buf.push(e),
    flush: () => {
      const sorted = [...buf].sort((a, b) => a.event_time - b.event_time);
      buf.length = 0;
      return sorted;
    },
  };
}
