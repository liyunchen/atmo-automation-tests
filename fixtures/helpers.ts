import { describe, expect, it } from "vitest";
import { shouldRun, skipReason, type SkipCondition } from "./env.ts";

/**
 * 沿用 navos-mind/ui/src/test-helpers/control-ui-e2e.ts 的接口签名。
 * 实际接入项目时，把 `import` 路径改成相对仓内路径即可。
 */
export type MockGatewayRequest = {
  id: string;
  method: string;
  params?: unknown;
};

export interface MockGatewayControls {
  emitChatFinal(params: { runId: string; sessionKey?: string; text: string }): Promise<void>;
  emitGatewayEvent(event: string, payload?: unknown): Promise<void>;
  getRequests(method?: string): Promise<MockGatewayRequest[]>;
  waitForRequest(method: string): Promise<MockGatewayRequest>;
}

/**
 * 根据 SkipCondition 执行或跳过已实现用例。
 * 未实现用例必须使用 `it.todo`；空 callback 或仅注释 callback 会在收集阶段失败，防止解锁后假绿。
 */
export function conditionalIt(condition: SkipCondition | null) {
  return (name: string, fn: () => void | Promise<void>) => {
    const source = fn?.toString() ?? "";
    const withoutComments = source
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/(^|[^:])\/\/.*$/gm, "$1");
    const open = withoutComments.indexOf("{");
    const close = withoutComments.lastIndexOf("}");
    const body = open >= 0 && close > open
      ? withoutComments.slice(open + 1, close).trim()
      : withoutComments.split("=>").slice(1).join("=>").trim();
    if (!fn || !body) {
      throw new Error(`未实现用例必须使用 it.todo，禁止空测试体：${name}`);
    }
    if (condition === null || shouldRun(condition)) return it(name, fn);
    return it.skip(`${name} [SKIP: ${skipReason(condition)}]`, fn);
  };
}

/**
 * 用例标题统一前缀工具：保证与 mm 文档对齐。
 */
export function caseTitle(id: string, priority: "P0" | "P1" | "P2", description: string): string {
  return `${id} [${priority}] ${description}`;
}

/**
 * 标准断言工具：去除字符串里的零宽字符 / 全角空格干扰。
 */
export function normalize(text: string): string {
  return text.replace(/[\u200b\u200c\u200d\ufeff]/g, "").trim();
}

/**
 * 等待异步条件成立；最多等 timeoutMs。
 */
export async function waitFor(
  predicate: () => boolean | Promise<boolean>,
  options: { timeoutMs?: number; intervalMs?: number; message?: string } = {},
): Promise<void> {
  const timeoutMs = options.timeoutMs ?? 5000;
  const intervalMs = options.intervalMs ?? 50;
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error(options.message ?? `waitFor timeout after ${timeoutMs}ms`);
}

/**
 * 把 ledger entry 摊平成可断言的纯对象。
 */
export interface LedgerEntry {
  ledger_id: string;
  user_id: string;
  type: "topup" | "gift" | "freeze" | "unfreeze" | "consume" | "refund" | "expire";
  delta: number;
  balance_after: number;
  model_or_skill?: string;
  tokens_in?: number;
  tokens_out?: number;
  ref_ledger_id?: string;
  task_id?: string;
  idempotency_key?: string;
  created_at: number;
  bucket?: "gift" | "activity" | "paid";
  expires_at?: number | null;
}

/**
 * 把以下断言放在公共位置，避免每个 spec 重复实现。
 */
export const expectations = {
  hasOrderedSubsequence<T>(items: T[], expected: T[]): void {
    let idx = 0;
    for (const item of items) {
      if (item === expected[idx]) idx++;
      if (idx === expected.length) break;
    }
    expect(idx, `expected ordered subsequence ${JSON.stringify(expected)} in ${JSON.stringify(items)}`).toBe(
      expected.length,
    );
  },

  ledgerSumDelta(entries: LedgerEntry[], expected: number): void {
    const sum = entries.reduce((acc, e) => acc + e.delta, 0);
    expect(sum).toBe(expected);
  },

  refundReferences(entries: LedgerEntry[]): void {
    const refunds = entries.filter((e) => e.type === "refund");
    for (const refund of refunds) {
      expect(refund.ref_ledger_id, "refund 必须引用原 freeze 的 ledger_id").toBeTruthy();
      const ref = entries.find((e) => e.ledger_id === refund.ref_ledger_id);
      expect(ref?.type, "refund.ref_ledger_id 必须指向 freeze 流水").toBe("freeze");
    }
  },
};

/**
 * 一个轻量描述工厂：模块文件统一调用，自动把模块名带上。
 */
export function moduleDescribe(name: string, fn: () => void) {
  describe(name, fn);
}
