/**
 * Stripe Checkout / Webhook 桩
 *
 * 真实接入：
 *   - Stripe 沙箱环境直接覆盖 Visa / Mastercard / AmEx / Discover；JCB 用 4000-0000-0000-3220 沙箱卡。
 *   - 不支持卡：UnionPay 用真实拒付码 card_declined / unsupported_card。
 *   - 退款：调用 mock /api/test/refund/window 把订单的「7 天计时起点」前移。
 */

export type CardBrand = "visa" | "mastercard" | "amex" | "discover" | "jcb" | "unionpay";

export interface MockStripeIntent {
  amountUsd: number;
  packageId: string;
  cardBrand: CardBrand;
  /** 测试 PAY-021：模拟支付失败。 */
  forceFailure?: { errorCode: string };
  /** 测试 PAY-022/023：幂等性。同一个 idempotencyKey 应只生成一笔有效订单。 */
  idempotencyKey: string;
}

export interface MockStripeResult {
  status: "success" | "failed";
  intentId: string;
  errorCode?: string;
}

const intentLog = new Map<string, MockStripeResult>();

export async function createMockIntent(intent: MockStripeIntent): Promise<MockStripeResult> {
  if (intentLog.has(intent.idempotencyKey)) {
    return intentLog.get(intent.idempotencyKey)!;
  }
  if (intent.cardBrand === "unionpay") {
    const result: MockStripeResult = {
      status: "failed",
      intentId: `pi_${Date.now()}`,
      errorCode: "card_declined_unsupported_card",
    };
    intentLog.set(intent.idempotencyKey, result);
    return result;
  }
  if (intent.forceFailure) {
    const result: MockStripeResult = {
      status: "failed",
      intentId: `pi_${Date.now()}`,
      errorCode: intent.forceFailure.errorCode,
    };
    intentLog.set(intent.idempotencyKey, result);
    return result;
  }
  const result: MockStripeResult = { status: "success", intentId: `pi_${Date.now()}` };
  intentLog.set(intent.idempotencyKey, result);
  return result;
}

export function resetMockStripe(): void {
  intentLog.clear();
}

/**
 * 计算充值赠送：覆盖 PAY-001~PAY-004 用于本地预演。
 *  $50  → +10%
 *  $100 → +5% 封顶 5,000
 *  $500 → +1% 封顶 5,000
 *  其他充值 / 重复充值 → 无赠送
 */
export function expectedCreditDelta(input: { amountUsd: number; isFirstTopup: boolean }): {
  paid: number;
  gift: number;
  total: number;
} {
  const exchangeRate = 1000; // 1 USD = 1000 Credits（PRD §4.1 海外口径）
  const paid = input.amountUsd * exchangeRate;
  if (!input.isFirstTopup) {
    return { paid, gift: 0, total: paid };
  }
  if (input.amountUsd === 50) {
    const gift = Math.floor(paid * 0.1);
    return { paid, gift, total: paid + gift };
  }
  if (input.amountUsd === 100) {
    const gift = Math.min(Math.floor(paid * 0.05), 5_000);
    return { paid, gift, total: paid + gift };
  }
  if (input.amountUsd === 500) {
    const gift = Math.min(Math.floor(paid * 0.01), 5_000);
    return { paid, gift, total: paid + gift };
  }
  return { paid, gift: 0, total: paid };
}
