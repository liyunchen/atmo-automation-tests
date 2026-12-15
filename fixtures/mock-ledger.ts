import { expect } from "vitest";
import type { LedgerEntry } from "./helpers.ts";

/**
 * 内存版 ledger，方便 spec 直接断言扣减优先级 / 临期 / 退款。
 *
 * 真实接入时把 store 替换成对后端 /api/test/credits/ledger 的查询即可。
 */

export interface CreditBucket {
  bucket: "gift" | "activity" | "paid";
  amount: number;
  /** 单位：毫秒；paid = null 永久；gift = 当天 23:59:59.999；activity = 30 天滚动按笔到期。 */
  expiresAt: number | null;
  /** 创建时间，临期同类按 expiresAt 升序消耗 */
  createdAt: number;
}

export interface LedgerStore {
  uid: string;
  buckets: CreditBucket[];
  entries: LedgerEntry[];
}

export function createLedgerStore(uid: string): LedgerStore {
  return { uid, buckets: [], entries: [] };
}

export function totalBalance(store: LedgerStore, now: number = Date.now()): number {
  return store.buckets
    .filter((b) => b.expiresAt === null || b.expiresAt > now)
    .reduce((acc, b) => acc + b.amount, 0);
}

export function balanceByBucket(
  store: LedgerStore,
  bucket: CreditBucket["bucket"],
  now: number = Date.now(),
): number {
  return store.buckets
    .filter((b) => b.bucket === bucket && (b.expiresAt === null || b.expiresAt > now))
    .reduce((acc, b) => acc + b.amount, 0);
}

/**
 * 扣减优先级：gift → activity → paid；同类按 expiresAt 升序（临期优先）。
 * 用于本地预演 / 与服务端结果对账，对应 TC-CR-020/021/022/023。
 */
export function consumeCredits(
  store: LedgerStore,
  amount: number,
  meta: { taskId: string; modelOrSkill: string; idempotencyKey: string; now?: number },
): LedgerEntry[] {
  const now = meta.now ?? Date.now();
  let remaining = amount;
  const newEntries: LedgerEntry[] = [];

  const order: CreditBucket["bucket"][] = ["gift", "activity", "paid"];
  for (const bucketName of order) {
    if (remaining <= 0) break;
    const buckets = store.buckets
      .filter((b) => b.bucket === bucketName && (b.expiresAt === null || b.expiresAt > now) && b.amount > 0)
      .sort((a, b) => (a.expiresAt ?? Infinity) - (b.expiresAt ?? Infinity));
    for (const b of buckets) {
      if (remaining <= 0) break;
      const take = Math.min(b.amount, remaining);
      b.amount -= take;
      remaining -= take;
      const entry: LedgerEntry = {
        ledger_id: `lg_${store.entries.length + newEntries.length + 1}`,
        user_id: store.uid,
        type: "consume",
        delta: -take,
        balance_after: totalBalance(store, now),
        model_or_skill: meta.modelOrSkill,
        task_id: meta.taskId,
        idempotency_key: meta.idempotencyKey,
        created_at: now,
        bucket: bucketName,
        expires_at: b.expiresAt,
      };
      newEntries.push(entry);
    }
  }

  store.entries.push(...newEntries);
  return newEntries;
}

/**
 * 校验 freeze / unfreeze / consume / refund 事务一致：
 * 任意 task_id 下：consume.sum + refund.sum + unfreeze.sum = freeze.sum（绝对值）
 */
export function expectFreezeConsistency(store: LedgerStore, taskId: string): void {
  const entries = store.entries.filter((e) => e.task_id === taskId);
  const freezeAbs = entries.filter((e) => e.type === "freeze").reduce((acc, e) => acc + Math.abs(e.delta), 0);
  const consumeAbs = entries.filter((e) => e.type === "consume").reduce((acc, e) => acc + Math.abs(e.delta), 0);
  const refundAbs = entries.filter((e) => e.type === "refund").reduce((acc, e) => acc + Math.abs(e.delta), 0);
  const unfreezeAbs = entries.filter((e) => e.type === "unfreeze").reduce((acc, e) => acc + Math.abs(e.delta), 0);
  expect(consumeAbs + refundAbs + unfreezeAbs).toBe(freezeAbs);
}

export function expectIdempotency(store: LedgerStore, idempotencyKey: string, expectedConsumeCount = 1): void {
  const consumes = store.entries.filter(
    (e) => e.idempotency_key === idempotencyKey && e.type === "consume",
  );
  expect(consumes.length, `同 idempotency_key 仅一笔最终扣减`).toBe(expectedConsumeCount);
}
