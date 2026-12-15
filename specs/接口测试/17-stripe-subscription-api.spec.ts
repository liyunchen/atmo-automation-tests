import { describe, expect } from "vitest";
import { apiConfig, buildApiHeaders, buildCommon, isDateTime } from "../../fixtures/api-client.ts";
import { testEnv } from "../../fixtures/env.ts";
import { caseTitle, conditionalIt } from "../../fixtures/helpers.ts";
import {
  SUBSCRIPTION_GROUP_ID,
  SUBSCRIPTION_SCENE,
  buildContractPlanContextReq,
  buildCreateSubscriptionCheckoutSessionReq,
  buildQueryContractReq,
  buildSubscriptionPlansReq,
  contractBelongsToUid,
  flattenSubscriptionPlans,
  getContractPlanContext,
  getSubscriptionPlans,
  isCanceledSubscription,
  isSubscriptionAutoRenewing,
  queryContract,
  queryStripeDowngradeStatus,
  type ContractPlanContextResp,
} from "../../fixtures/subscription-api-client.ts";

const offline = conditionalIt(null);
const live = conditionalIt("api-live");

describe("Navos 2.5 Stripe 订阅支付 API", () => {
  describe("A. L1 离线请求与状态契约", () => {
    offline(caseTitle("SUB-REQ-001", "P0", "订阅套餐请求使用专属场景与分组"), () => {
      const req = buildSubscriptionPlansReq();
      expect(req.scene).toBe(SUBSCRIPTION_SCENE);
      expect(req.is_continuous).toBe(1);
      expect(req.show).toEqual([SUBSCRIPTION_GROUP_ID]);
    });

    offline(caseTitle("SUB-REQ-002", "P1", "订阅套餐请求允许覆盖 common 且 request_id 唯一"), () => {
      const first = buildSubscriptionPlansReq({ common: buildCommon({ lang: "enUS" }) });
      const second = buildSubscriptionPlansReq();
      expect(first.common.lang).toBe("enUS");
      expect(first.common.request_id).not.toBe(second.common.request_id);
    });


    offline(caseTitle("SUB-REQ-003", "P0", "套餐上下文固定查询连续订阅场景"), () => {
      const req = buildContractPlanContextReq();
      expect(req.scene).toBe(SUBSCRIPTION_SCENE);
      expect(req.is_continuous).toBe(1);
    });

    offline(caseTitle("SUB-REQ-004", "P0", "合约查询携带 navos 与 contract_id"), () => {
      const req = buildQueryContractReq("ct-test-001");
      expect(req.payapp).toBe("navos");
      expect(req.contract_id).toBe("ct-test-001");
    });

    offline(caseTitle("SUB-REQ-005", "P0", "转发层 Header 按配置注入"), () => {
      const headers = buildApiHeaders({
        authorization: "test-authorization-value",
        grayKey: "test-gray-key",
        origin: "https://web.test.invalid",
        referer: "https://web.test.invalid/",
      });
      expect(headers.Authorization).toBe("test-authorization-value");
      expect(headers["X-Cf-Gray-Key"]).toBe("test-gray-key");
      expect(headers.Origin).toBe("https://web.test.invalid");
      expect(headers.Referer).toBe("https://web.test.invalid/");
    });

    offline(caseTitle("SUB-REQ-006", "P0", "灰度 common 字段可完整构造"), () => {
      const common = buildCommon({
        app_id: "1000",
        open_id: "user-open-id",
        version: "188",
        vip_version: "188",
        channel: "1600",
        tryno: "1600",
        oemid: "navos-global",
        platform: "",
      });
      expect(common.app_id).toBe("1000");
      expect(common.open_id).toBe("user-open-id");
      expect(common.channel).toBe("1600");
      expect(common.tryno).toBe("1600");
      expect(common.oemid).toBe("navos-global");
      expect(common.platform).toBe("");
    });

    offline(caseTitle("SUB-REQ-007", "P0", "订阅 Checkout Session 请求结构正确"), () => {
      const req = buildCreateSubscriptionCheckoutSessionReq({
        plan_id: "navos_plus_monthly",
        success_url: "https://web.test.invalid/stripe/checkout/success?session_id={CHECKOUT_SESSION_ID}",
        cancel_url: "https://web.test.invalid/stripe/checkout/cancel",
      });
      expect(req.payapp).toBe("navos");
      expect(req.plan_id).toBe("navos_plus_monthly");
      expect(req.success_url).toContain("{CHECKOUT_SESSION_ID}");
      expect(req.cancel_url).toMatch(/^https:\/\//);
    });

    offline(caseTitle("SUB-REQ-008", "P0", "contract_id 使用 BigInt 精确识别归属 UID 分片"), () => {
      const contractId = "ct20260102030465432112345678";
      expect(contractBelongsToUid(contractId, "987654321")).toBe(true);
      expect(contractBelongsToUid(contractId, "987000001")).toBe(false);
    });

    offline(caseTitle("SUB-REQ-009", "P1", "无效 contract_id 或 UID 不推断归属"), () => {
      expect(contractBelongsToUid("invalid-contract", "987654321")).toBeNull();
      expect(contractBelongsToUid("ct20260102030465432112345678", "invalid-uid")).toBeNull();
    });

    offline(caseTitle("SUB-STATE-001", "P0", "1999 年哨兵 cancel_time 不误判取消"), () => {
      const canceled = isCanceledSubscription({
        contract_id: "ct-1",
        status: "signed",
        sign_time: "2026-07-01 00:00:00",
        cancel_time: "1999-01-01 00:00:00",
      });
      expect(canceled).toBe(false);
    });

    offline(caseTitle("SUB-STATE-002", "P0", "cancel_time 晚于 sign_time 判定已取消"), () => {
      const canceled = isCanceledSubscription({
        contract_id: "ct-1",
        status: "signed",
        sign_time: "2026-07-01 00:00:00",
        cancel_time: "2026-07-20 12:00:00",
      });
      expect(canceled).toBe(true);
    });

    offline(caseTitle("SUB-STATE-003", "P0", "待降级到免费判定已取消续订"), () => {
      expect(isCanceledSubscription(
        { contract_id: "ct-1", status: "signed" },
        { has_pending_downgrade: true, new_plan_id: "" },
      )).toBe(true);
    });

    offline(caseTitle("SUB-STATE-004", "P0", "待降级到付费套餐不判定取消续订"), () => {
      expect(isCanceledSubscription(
        { contract_id: "ct-1", status: "signed" },
        { has_pending_downgrade: true, new_plan_id: "navos_plus_monthly" },
      )).toBe(false);
    });

    offline(caseTitle("SUB-STATE-005", "P0", "signed 且未取消时自动续费生效"), () => {
      expect(isSubscriptionAutoRenewing(
        { contract_id: "ct-1", status: "signed" },
        { has_pending_downgrade: false },
      )).toBe(true);
      expect(isSubscriptionAutoRenewing(
        { contract_id: "ct-1", status: "signing" },
        { has_pending_downgrade: false },
      )).toBe(false);
    });

    offline(caseTitle("SUB-SCHEMA-001", "P1", "摊平订阅套餐并保留周期积分字段"), () => {
      const packages = flattenSubscriptionPlans({
        resp_common: { ret: 0, msg: "" },
        groups: [{
          group_code: "plus",
          packages: [{
            id: 1,
            product_id: "navos_plus_monthly",
            currency: "USD",
            scene: SUBSCRIPTION_SCENE,
            current_price: 20,
            integral_subscription_info: {
              amount_per_period: 4400,
              period_type: "monthly",
              period_interval: 1,
              total_periods: 1,
            },
          }],
        }],
      });
      expect(packages).toHaveLength(1);
      expect(packages[0].integral_subscription_info?.amount_per_period).toBe(4400);
    });
  });


  describe("B. L3 只读订阅 API", () => {
    live(caseTitle("API-SUB-PLANS-001", "P0", "获取连续订阅套餐"), async () => {
      const res = await getSubscriptionPlans();
      expect(res.transportError, res.transportError).toBeUndefined();
      expect(res.ret, `msg=${res.msg}`).toBe(0);
      const packages = flattenSubscriptionPlans(res.body);
      expect(packages.length, "订阅套餐不能为空").toBeGreaterThan(0);
      for (const plan of packages) {
        expect(plan.product_id, "product_id 非空").toBeTruthy();
        expect(plan.currency, "currency 非空").toBeTruthy();
        expect(plan.current_price, "价格不能为负").toBeGreaterThanOrEqual(0);
        expect(plan.scene === SUBSCRIPTION_SCENE || plan.scene === "", "scene 应为订阅场景或由后端省略").toBe(true);
      }
    });

    live(caseTitle("API-SUB-PLANS-002", "P0", "订阅积分周期字段结构正确"), async () => {
      const res = await getSubscriptionPlans();
      expect(res.transportError, res.transportError).toBeUndefined();
      expect(res.ret, `msg=${res.msg}`).toBe(0);
      const packages = flattenSubscriptionPlans(res.body);
      const withCredits = packages.filter((plan) => plan.integral_subscription_info);
      expect(withCredits.length, "至少一个套餐应配置周期积分").toBeGreaterThan(0);
      for (const plan of withCredits) {
        const info = plan.integral_subscription_info!;
        expect(info.amount_per_period).toBeGreaterThanOrEqual(0);
        expect(info.period_interval).toBeGreaterThanOrEqual(0);
        expect(info.total_periods).toBeGreaterThanOrEqual(0);
        expect(typeof info.period_type).toBe("string");
      }
      const paidPlans = withCredits.filter(
        (plan) => plan.product_id !== "navos_free_monthly" && plan.current_price > 0,
      );
      expect(paidPlans.length, "至少一个付费订阅套餐").toBeGreaterThan(0);
      for (const plan of paidPlans) {
        const info = plan.integral_subscription_info!;
        expect(info.amount_per_period).toBeGreaterThan(0);
        expect(info.period_interval).toBeGreaterThan(0);
        expect(info.total_periods).toBeGreaterThan(0);
        expect(info.period_type).toBeTruthy();
      }
    });

    live(caseTitle("API-PLAN-CTX-001", "P0", "套餐上下文响应可区分签约与一次性用户"), async () => {
      const res = await getContractPlanContext();
      expect(res.transportError, res.transportError).toBeUndefined();
      expect(res.ret, `msg=${res.msg}`).toBe(0);
      const current = res.body.current_plan;
      expect(current === null || current === undefined || typeof current.product_id === "string").toBe(true);
      if (current) {
        expect(current.product_id).toBeTruthy();
        expect(typeof current.integral).toBe("number");
        expect(typeof current.period_unit).toBe("string");
        if (current.contract_id !== undefined) expect(typeof current.contract_id).toBe("string");
      }
      expect(res.body.upgradable_plans === undefined || Array.isArray(res.body.upgradable_plans)).toBe(true);
    });

    live(caseTitle("API-CONTRACT-001", "P0", "套餐上下文引用的合约可查询且取消判定一致"), async () => {
      const context = await getContractPlanContext();
      expect(context.transportError, context.transportError).toBeUndefined();
      expect(context.ret, `msg=${context.msg}`).toBe(0);
      const contractId = context.body.current_plan?.contract_id;
      if (!contractId) {
        expect(context.body.current_plan?.contract_id, "当前账号无上下文合约；显式合约强校验需配置 NAVOS_API_CONTRACT_ID").toBeUndefined();
        return;
      }
      const [contractRes, downgradeRes] = await Promise.all([
        queryContract(contractId),
        queryStripeDowngradeStatus(),
      ]);
      expect(contractRes.transportError, contractRes.transportError).toBeUndefined();
      expect(contractRes.ret, `contract msg=${contractRes.msg}`).toBe(0);
      expect(contractRes.body.contract?.contract_id).toBe(contractId);
      expect(["signed", "signing", "cancel", "unknown"]).toContain(contractRes.body.contract?.status);
      expect(downgradeRes.transportError, downgradeRes.transportError).toBeUndefined();
      expect(downgradeRes.ret, `downgrade msg=${downgradeRes.msg}`).toBe(0);
      expect(typeof downgradeRes.body.has_pending_downgrade).toBe("boolean");
      if (contractRes.body.contract?.status === "signed") {
        expect(typeof isCanceledSubscription(contractRes.body.contract, downgradeRes.body)).toBe("boolean");
      }
    });

    if (apiConfig.contractId) {
      const belongsToConfiguredUid = contractBelongsToUid(apiConfig.contractId, apiConfig.uid);
      const explicitCaseId = belongsToConfiguredUid === false
        ? "API-CONTRACT-AUTH-001"
        : "API-CONTRACT-OWNER-001";
      const explicitCaseTitle = belongsToConfiguredUid === false
        ? "非归属账号不能读取显式 contract_id"
        : "归属账号强校验显式 contract_id 与时间字段";

      live(caseTitle(explicitCaseId, "P0", explicitCaseTitle), async () => {
        expect(belongsToConfiguredUid, "contract_id 或 UID 格式无效，无法判定归属场景").not.toBeNull();

        if (belongsToConfiguredUid === false) {
          const authProbe = await getContractPlanContext();
          expect(authProbe.transportError, authProbe.transportError).toBeUndefined();
          expect(
            authProbe.ret,
            `Foreign-user 凭证必须先通过鉴权，不能把凭证失效误判为越权拦截：msg=${authProbe.msg}`,
          ).toBe(0);
        }

        const res = await queryContract(apiConfig.contractId);
        expect(res.transportError, res.transportError).toBeUndefined();

        if (belongsToConfiguredUid === false) {
          expect(res.ret, `跨用户查询应正常处理并隐藏合约：msg=${res.msg}`).toBe(0);
          expect(res.body.contract, "非归属账号不应获得目标合约详情").toBeFalsy();
          return;
        }

        expect(res.ret, `contract msg=${res.msg}`).toBe(0);
        const contract = res.body.contract;
        expect(contract, "归属账号必须返回目标合约").toBeTruthy();
        if (!contract) throw new Error("归属账号未返回目标合约");
        expect(contract.contract_id).toBe(apiConfig.contractId);
        expect(["signed", "signing", "cancel"]).toContain(contract.status);
        expect(Number.isInteger(contract.pay_num)).toBe(true);
        expect(contract.pay_num).toBeGreaterThanOrEqual(0);

        if (apiConfig.expectSignedContract) expect(contract.status).toBe("signed");
        if (contract.status === "signed" || contract.status === "cancel") {
          expect(isDateTime(contract.sign_time), "sign_time 应为非零标准时间").toBe(true);
          expect(isDateTime(contract.next_pay_time), "next_pay_time 应为非零标准时间").toBe(true);
          expect(isDateTime(contract.last_pay_time), "last_pay_time 应为非零标准时间").toBe(true);
        }
        if (contract.status === "cancel" || apiConfig.expectContractCancelTime) {
          expect(isDateTime(contract.cancel_time), "cancel_time 应返回非零标准时间").toBe(true);
          expect(contract.cancel_time).not.toBe("1999-01-01 00:00:00");
        }
      });
    }

    live(caseTitle("API-AUTH-001", "P0", "无效 token 不泄露套餐上下文"), async () => {
      const res = await getContractPlanContext({
        common: buildCommon({ token: "invalid-token-for-auto-test", uid: undefined }),
      });
      expect(res.transportError, res.transportError).toBeUndefined();
      const rejectedOrEmpty = res.ret !== 0 || !res.body.current_plan;
      expect(rejectedOrEmpty, "无效 token 不应返回当前套餐/合约").toBe(true);
    });
  });

  // 防止 L1 被误读为真实接口覆盖。
  if (!testEnv.apiLiveEnabled) {
    describe("C. 覆盖口径", () => {
      offline(caseTitle("SUB-SCOPE-001", "P2", "L1 仅验证请求与状态契约"), () => {
        expect(testEnv.apiLiveEnabled).toBe(false);
      });
    });
  }
});
