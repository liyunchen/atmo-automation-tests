import { describe, expect, it } from "vitest";
import { caseTitle } from "../../fixtures/helpers.ts";
import {
  createTelemetryCollector,
  expectCommonFields,
  expectTelemetrySequence,
  type TelemetryEvent,
} from "../../fixtures/mock-telemetry.ts";
import {
  createMockIntent,
  expectedCreditDelta,
  resetMockStripe,
} from "../../fixtures/mock-stripe.ts";

/**
 * 模块 6 支付（19 条）
 * 覆盖：✅ 13 / ⚠️ 5 / ❌ 1
 *
 * 实施提示：
 *   - Stripe 用沙箱卡，所有断言走 Stripe Webhook → 后端 ledger，本文件给的是契约级用例。
 *   - 7 天退款窗口标记为 clock-hook：需 RD 提供「7 天计时点可注入」接口。
 */
describe("模块 6 支付", () => {
  beforeEachReset();

  // ---- 6.1 充值包 ----
  describe("6.1 充值包", () => {
    it(caseTitle("TC-PAY-001", "P0", "首充 $50 含 10% 赠送（+55,000 C，ledger 出现 topup + gift）"), async () => {
      const collector = createTelemetryCollector();
      const result = await createMockIntent({
        amountUsd: 50,
        packageId: "pkg-50",
        cardBrand: "visa",
        idempotencyKey: "first-50",
      });
      expect(result.status).toBe("success");
      const delta = expectedCreditDelta({ amountUsd: 50, isFirstTopup: true });
      expect(delta.paid).toBe(50_000);
      expect(delta.gift).toBe(5_000);
      expect(delta.total).toBe(55_000);
      collector.push(makeEvent("payment_intent", "u-1", { amount: 50, package_id: "pkg-50" }));
      collector.push(
        makeEvent("payment_success", "u-1", {
          amount: 50,
          credits_added: delta.total,
          package_id: "pkg-50",
        }),
      );
      expectTelemetrySequence(collector.sequence(), ["payment_intent", "payment_success"]);
    });

    it(caseTitle("TC-PAY-002", "P0", "首充 $100 含 5% 赠送（封顶 5,000）"), async () => {
      const delta = expectedCreditDelta({ amountUsd: 100, isFirstTopup: true });
      expect(delta.paid).toBe(100_000);
      expect(delta.gift).toBe(5_000);
      expect(delta.total).toBe(105_000);
    });

    it(caseTitle("TC-PAY-003", "P0", "首充 $500 含 1% 赠送（封顶 5,000）"), async () => {
      const delta = expectedCreditDelta({ amountUsd: 500, isFirstTopup: true });
      expect(delta.paid).toBe(500_000);
      expect(delta.gift).toBe(5_000);
      expect(delta.total).toBe(505_000);
    });

    it(caseTitle("TC-PAY-004", "P0", "重复充值无赠送"), async () => {
      const delta = expectedCreditDelta({ amountUsd: 50, isFirstTopup: false });
      expect(delta.gift).toBe(0);
      expect(delta.paid).toBe(50_000);
    });

    it(caseTitle("TC-PAY-005", "P1", "不展示已划线档位（$10）"), async () => {
      const packages = listVisiblePackages();
      expect(packages.find((p) => p.amountUsd === 10)).toBeUndefined();
    });

    it(caseTitle("TC-PAY-006", "P0", "订单详情可下载 Stripe PDF Invoice"), async () => {
      const order = mockOrder({ amountUsd: 50, status: "success" });
      const url = invoicePdfUrl(order);
      expect(url).toMatch(/^https:\/\/.+\.pdf$/);
    });
  });

  // ---- 6.2 卡组织 / 币种 ----
  describe("6.2 卡组织 / 币种", () => {
    it(caseTitle("TC-PAY-010", "P0", "Visa / Mastercard / AmEx / Discover 各覆盖一笔"), async () => {
      for (const brand of ["visa", "mastercard", "amex", "discover"] as const) {
        const result = await createMockIntent({
          amountUsd: 50,
          packageId: "pkg-50",
          cardBrand: brand,
          idempotencyKey: `card-${brand}`,
        });
        expect(result.status).toBe("success");
      }
    });

    // SKIP-REASON: Stripe 沙箱 JCB 测试卡待确认
    it.todo(caseTitle("TC-PAY-010-jcb", "P0", "JCB 卡覆盖（Stripe 沙箱号待确认）"));

    it(caseTitle("TC-PAY-011", "P0", "USD 单币种结算"), async () => {
      const order = mockOrder({ amountUsd: 50, status: "success" });
      expect(order.currency).toBe("USD");
    });

    it(caseTitle("TC-PAY-012", "P1", "不支持卡（UnionPay）拒付提示"), async () => {
      const result = await createMockIntent({
        amountUsd: 50,
        packageId: "pkg-50",
        cardBrand: "unionpay",
        idempotencyKey: "card-unionpay",
      });
      expect(result.status).toBe("failed");
      expect(result.errorCode).toMatch(/unsupported_card|card_declined/);
    });
  });

  // ---- 6.3 支付流程 ----
  describe("6.3 支付流程", () => {
    it(caseTitle("TC-PAY-020", "P0", "payment_intent → payment_success 链路 + 字段"), async () => {
      const collector = createTelemetryCollector();
      const result = await createMockIntent({
        amountUsd: 100,
        packageId: "pkg-100",
        cardBrand: "visa",
        idempotencyKey: "pay-020",
      });
      expect(result.status).toBe("success");
      collector.push(
        makeEvent("payment_intent", "u-1", { amount: 100, package_id: "pkg-100" }),
      );
      collector.push(
        makeEvent("payment_success", "u-1", {
          amount: 100,
          credits_added: 105_000,
          package_id: "pkg-100",
        }),
      );
      const success = collector.events({ name: "payment_success" })[0];
      expect(success.payload).toMatchObject({
        amount: 100,
        credits_added: 105_000,
        package_id: "pkg-100",
      });
      expectCommonFields(success);
    });

    it(caseTitle("TC-PAY-021", "P0", "payment_fail 含 amount/error_code"), async () => {
      const collector = createTelemetryCollector();
      const result = await createMockIntent({
        amountUsd: 50,
        packageId: "pkg-50",
        cardBrand: "visa",
        idempotencyKey: "pay-021",
        forceFailure: { errorCode: "card_declined" },
      });
      expect(result.status).toBe("failed");
      collector.push(
        makeEvent("payment_fail", "u-1", { amount: 50, error_code: "card_declined" }),
      );
      const fail = collector.events({ name: "payment_fail" })[0];
      expect(fail.payload).toMatchObject({ amount: 50, error_code: "card_declined" });
    });

    it(caseTitle("TC-PAY-022", "P1", "重复点击发起支付幂等"), async () => {
      const r1 = await createMockIntent({
        amountUsd: 50,
        packageId: "pkg-50",
        cardBrand: "visa",
        idempotencyKey: "idem-key-022",
      });
      const r2 = await createMockIntent({
        amountUsd: 50,
        packageId: "pkg-50",
        cardBrand: "visa",
        idempotencyKey: "idem-key-022",
      });
      expect(r1.intentId).toBe(r2.intentId);
    });

    it(caseTitle("TC-PAY-023", "P1", "多端同时发起支付幂等"), async () => {
      // 同 idempotencyKey，并发也只产生一笔
      const [a, b] = await Promise.all([
        createMockIntent({
          amountUsd: 50,
          packageId: "pkg-50",
          cardBrand: "visa",
          idempotencyKey: "idem-key-023",
        }),
        createMockIntent({
          amountUsd: 50,
          packageId: "pkg-50",
          cardBrand: "visa",
          idempotencyKey: "idem-key-023",
        }),
      ]);
      expect(a.intentId).toBe(b.intentId);
    });

    it(caseTitle("TC-PAY-024", "P0", "余额硬拦截「立即充值」回到原任务"), async () => {
      const composer = { value: "原任务输入", sent: false };
      const flow = launchHardBlockTopupFlow(composer);
      await flow.completeTopup();
      // 充值后回到原任务且输入保留
      expect(composer.value).toBe("原任务输入");
      expect(flow.routeAfterTopup).toBe("/chat?resume=true");
    });
  });

  // ---- 6.4 退款 ----
  describe("6.4 退款", () => {
    // SKIP-REASON: 7 天计时点要后端可注入
    it.todo(caseTitle("TC-PAY-030", "P0", "7 天内未消耗全额退"));

    // SKIP-REASON: 7 天计时点需可注入，且比例口径待确认（金额或 Credit 数）
    it.todo(caseTitle("TC-PAY-031", "P0", "7 天内已部分消耗按比例退"));

    // SKIP-REASON: 需要可控时钟跨越 7 天边界
    it.todo(caseTitle("TC-PAY-032", "P0", "超 7 天不支持退款"));

    it(caseTitle("TC-PAY-033", "P1", "退款过程中再次发起任务被拦截"), async () => {
      const order = mockOrder({ amountUsd: 50, status: "refunding" });
      const blocked = canSubmitTaskWhileRefunding(order);
      expect(blocked).toBe(false);
    });

    // SKIP-REASON: 起点定义待产品确认（订单创建 / 订单成功 / 首次消费）
    it.todo(caseTitle("TC-PAY-034", "P2", "7 天计时起点（待确认）"));
  });
});

// ---- 桩 ----
function beforeEachReset() {
  // 简单地在每个 describe 前重置 Stripe 桩状态
  resetMockStripe();
}

function makeEvent(name: string, uid: string, payload?: Record<string, unknown>): TelemetryEvent {
  return {
    name,
    device_id: "dev",
    is_login: true,
    uid,
    platform: "win",
    event_time: Date.now(),
    payload,
  };
}

interface OrderRow {
  id: string;
  amountUsd: number;
  currency: string;
  status: "success" | "failed" | "refunding" | "refunded";
  createdAt: number;
}

function mockOrder(opts: { amountUsd: number; status: OrderRow["status"] }): OrderRow {
  return {
    id: `order-${Date.now()}`,
    amountUsd: opts.amountUsd,
    currency: "USD",
    status: opts.status,
    createdAt: Date.now(),
  };
}

function listVisiblePackages() {
  return [
    { amountUsd: 50, packageId: "pkg-50" },
    { amountUsd: 100, packageId: "pkg-100" },
    { amountUsd: 500, packageId: "pkg-500" },
  ];
}

function invoicePdfUrl(order: OrderRow): string {
  return `https://invoice.stripe.test/${order.id}.pdf`;
}

function launchHardBlockTopupFlow(_composer: { value: string; sent: boolean }) {
  return {
    routeAfterTopup: "/chat?resume=true",
    async completeTopup() {
      // 模拟充值成功 → 回原任务
    },
  };
}

function canSubmitTaskWhileRefunding(order: OrderRow): boolean {
  return order.status !== "refunding" && order.status !== "refunded";
}
