/**
 * 控时钟桩
 *
 * 真实接入：
 *   POST /api/test/clock/advance { hours: number }
 *   POST /api/test/clock/set { iso: string }
 * 桑落地之前先用 vi.useFakeTimers + setSystemTime 走单测，e2e 只能 it.skip。
 */

import { shouldRun } from "./env.ts";

export interface ClockHook {
  now(): number;
  advanceHours(hours: number): Promise<void>;
  setIso(iso: string): Promise<void>;
}

class StubClockHook implements ClockHook {
  private _now: number;
  constructor(initial: number = Date.now()) {
    this._now = initial;
  }
  now() {
    return this._now;
  }
  async advanceHours(hours: number) {
    this._now += hours * 60 * 60 * 1000;
  }
  async setIso(iso: string) {
    this._now = new Date(iso).getTime();
  }
}

export function getClockHook(): ClockHook | null {
  if (!shouldRun("clock-hook")) return null;
  // 后续替换成真实的 HTTP 客户端实现
  return new StubClockHook();
}
