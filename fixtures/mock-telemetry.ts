import { expect } from "vitest";

/**
 * 埋点收集器 stub：
 * - 真实接入时建议把客户端 telemetry SDK 改成可挂入 collector，或在 mitmproxy 拦截 /telemetry/batch。
 * - 这里给出统一的 API，spec 只调用 createTelemetryCollector / waitForEvent / expectSequence。
 */

export interface TelemetryEvent {
  name: string;
  device_id: string;
  is_login: boolean;
  uid?: string | null;
  platform: "ios" | "android" | "win" | "mac";
  event_time: number;
  payload?: Record<string, unknown>;
}

export interface TelemetryCollector {
  push(event: TelemetryEvent): void;
  events(filter?: Partial<Pick<TelemetryEvent, "name" | "uid">>): TelemetryEvent[];
  waitFor(name: string, timeoutMs?: number): Promise<TelemetryEvent>;
  reset(): void;
  /** 返回原始事件按时间升序的 name 序列。 */
  sequence(): string[];
}

export function createTelemetryCollector(): TelemetryCollector {
  const buf: TelemetryEvent[] = [];
  return {
    push(event) {
      buf.push(event);
    },
    events(filter) {
      return buf.filter((e) =>
        (!filter?.name || e.name === filter.name) && (!filter?.uid || e.uid === filter.uid),
      );
    },
    async waitFor(name, timeoutMs = 5000) {
      const start = Date.now();
      while (Date.now() - start < timeoutMs) {
        const hit = buf.find((e) => e.name === name);
        if (hit) return hit;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      throw new Error(`telemetry event not seen in ${timeoutMs}ms: ${name}`);
    },
    reset() {
      buf.length = 0;
    },
    sequence() {
      return [...buf].sort((a, b) => a.event_time - b.event_time).map((e) => e.name);
    },
  };
}

/**
 * 通用必采字段断言，对应 TC-TR-001 / 002 / 003。
 */
export function expectCommonFields(event: TelemetryEvent): void {
  expect(event.device_id, "device_id 必填").toBeTruthy();
  expect(event.event_time, "event_time 必填").toBeTypeOf("number");
  expect(["ios", "android", "win", "mac"]).toContain(event.platform);
  if (event.is_login) {
    expect(event.uid, "登录态下 uid 必填").toBeTruthy();
  }
}

/**
 * 校验序列「按出现顺序」包含 expected 子序列（其它事件可穿插）。
 */
export function expectTelemetrySequence(actual: string[], expected: string[]): void {
  let idx = 0;
  for (const name of actual) {
    if (name === expected[idx]) idx++;
    if (idx === expected.length) break;
  }
  expect(
    idx,
    `事件链路不完整：实际=${JSON.stringify(actual)}，期望子序列=${JSON.stringify(expected)}`,
  ).toBe(expected.length);
}
