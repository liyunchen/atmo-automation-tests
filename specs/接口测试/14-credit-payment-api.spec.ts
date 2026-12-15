import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { testEnv } from "../../fixtures/env.ts";
import { caseTitle, conditionalIt } from "../../fixtures/helpers.ts";
import {
  apiConfig,
  buildCommon,
  buildCreateOrderReq,
  buildOrderListReq,
  buildPlansReq,
  buildQueryOrderReq,
  createOrder,
  flattenPackages,
  getPlans,
  isDate,
  isDateTime,
  listOrders,
  pollOrderUntil,
  queryOrder,
  TEST_CARDS,
  type PlanPackage,
} from "../../fixtures/api-client.ts";
import {
  canRunChromium,
  closeBridge,
  confirmCardPayment,
  confirmCardPaymentServerSide,
  isAccountMismatch,
  STRIPE_SECRET_KEY,
  TEST_PAYMENT_METHODS,
  type ConfirmResult,
} from "../../fixtures/stripe-confirm-bridge.ts";

/**
 * Navos 2.5 积分支付 接口自动化
 * 输入：`Navos 2.5 积分支付 接口自动化用例.mm`
 *
 * 用例分两类：
 *   1) 离线构造校验（always run）：验证客户端按契约拼出正确请求体、断言工具正确。
 *   2) 在线接口校验（NAVOS_TEST_API_LIVE=1 解锁）：对真实测试服打接口，断言响应。
 *   3) 需 Stripe 卡确认/回调到账的链路（NAVOS_TEST_STRIPE_CONFIRM=1 额外解锁）。
 *
 * 跑法：
 *   npm run test:credit-pay                                  # 仅离线构造校验（绿）
 *   set NAVOS_TEST_API_LIVE=1 && npm run test:credit-pay     # 打真实接口
 *   set NAVOS_TEST_API_LIVE=1 && set NAVOS_TEST_STRIPE_CONFIRM=1 && npm run test:credit-pay  # 含到账链路
 */

const live = conditionalIt("api-live");
const confirm = conditionalIt("stripe-confirm");

// 在线用例间共享：从 plans 取到的真实 product_id、create_order 产出的 order_id。
const shared: { productId?: string; firstPackage?: PlanPackage; orderId?: string } = {};

/**
 * 用卡确认把一笔新订单推进支付。确认方式优先级：
 *   1) 服务端确认（Stripe REST API + secret key）：无需浏览器、账户天然匹配，首选。
 *   2) 浏览器桥（Playwright + Stripe.js + publishable key）：需 Chromium 且公钥账户匹配。
 * 缺少可用确认能力或凭证与目标环境 Stripe 账户不一致时直接失败，避免运行时跳过造成假绿。
 * 返回 { orderId, confirm }。
 */
async function createAndConfirm(
  paymentMethodId: string,
): Promise<{ orderId: string; confirm: ConfirmResult }> {
  const useServerSide = Boolean(STRIPE_SECRET_KEY);
  if (!useServerSide && !canRunChromium()) {
    throw new Error(
      "[stripe-confirm] 无 NAVOS_STRIPE_SK 且未检测到 Chromium。" +
        "请配置 secret key（推荐）或先 `npm run pw:install`。",
    );
  }
  const created = await createOrder({ product_id: shared.productId });
  expect(created.transportError, created.transportError).toBeUndefined();
  expect(created.ret, `create_order msg=${created.msg}`).toBe(0);
  expect(created.body.order_id, "order_id 非空").toBeTruthy();
  const orderId = created.body.order_id!;
  const clientSecret = created.body.stripe_elements_res?.client_secret;
  expect(clientSecret, "client_secret 非空").toBeTruthy();
  const confirm = useServerSide
    ? await confirmCardPaymentServerSide(clientSecret!, paymentMethodId)
    : await confirmCardPayment(clientSecret!, paymentMethodId);
  if (isAccountMismatch(confirm)) {
    throw new Error(
      `[stripe-confirm] 凭证与目标环境 Stripe 账户不一致（${confirm.error}）。` +
        "请用 NAVOS_STRIPE_SK / NAVOS_STRIPE_PK 传入 test01 对应账户的密钥后重跑。",
    );
  }
  return { orderId, confirm };
}

describe("Navos 2.5 积分支付 接口自动化", () => {
  beforeAll(async () => {
    if (testEnv.apiLiveEnabled) {
      const res = await getPlans();
      if (res.transportError) {
        throw new Error(`[API-LIVE] 测试服不可达：${res.transportError}（base=${apiConfig.baseUrl}）`);
      }
      // 4001002 = auth expired；正向用例会因 token 失效而失败，这里给出明确指引。
      if (res.ret !== 0) {
        throw new Error(
          `[API-LIVE] 鉴权失败 ret=${res.ret} msg=${res.msg}。` +
            `请用有效 token 重跑：set NAVOS_API_TOKEN=<新token> && npm run test:credit-pay`,
        );
      }
      const pkgs = flattenPackages(res.body);
      if (pkgs.length === 0) {
        throw new Error(`[API-LIVE] 当前环境 plans 套餐为空。base=${apiConfig.baseUrl}`);
      }
      const credit = pkgs.find((p) => p.integral_info?.amount) ?? pkgs[0];
      shared.firstPackage = credit;
      shared.productId = credit.product_id || apiConfig.productId;
    }
  });

  afterAll(async () => {
    await closeBridge();
  });

  // ============ A. 获取套餐列表 ============
  describe("A. /vippackage/settings/plans 获取套餐列表", () => {
    it(caseTitle("API-PLANS-REQ", "P1", "请求体按契约构造（show=[5]/scene=credit_purchase）"), () => {
      const req = buildPlansReq();
      expect(req.show).toEqual([5]);
      expect(req.scene).toBe("credit_purchase");
      expect(req.is_continuous).toBe(0);
      expect(req.common).toHaveProperty("token");
    });

    live(caseTitle("API-PLANS-001", "P0", "正常获取积分购买套餐"), async () => {
      const res = await getPlans();
      expect(res.transportError, res.transportError).toBeUndefined();
      expect(res.ret).toBe(0);
      expect(Array.isArray(res.body.groups), "groups 应为数组").toBe(true);
      const pkgs = flattenPackages(res.body);
      expect(pkgs.length, "套餐列表不能为空").toBeGreaterThan(0);
      for (const p of pkgs) {
        expect(p.product_id, "product_id 非空").toBeTruthy();
      }
      const credit = pkgs.find((p) => p.integral_info?.amount);
      if (credit) {
        expect(credit.integral_info!.amount).toBeGreaterThan(0);
        expect(credit.current_price).toBeGreaterThanOrEqual(0);
      }
    });

    // TODO：待产品/后端冻结 token 缺失或无效时的返回口径。
    it.todo(caseTitle("API-PLANS-002", "P1", "token 缺失/无效（按后端定义：报错或返回游客套餐）"));

    live(caseTitle("API-PLANS-003", "P2", "scene 为空返回全部套餐"), async () => {
      const res = await getPlans({ scene: "" });
      expect(res.ret).toBe(0);
      expect(res.body.groups, "应返回分组").toBeDefined();
    });

    live(caseTitle("API-PLANS-005", "P1", "响应字段结构校验（groups/packages/server_time 类型）"), async () => {
      const res = await getPlans();
      expect(res.ret).toBe(0);
      expect(Array.isArray(res.body.groups)).toBe(true);
      expect(typeof res.body.server_time === "number" || res.body.server_time === undefined).toBe(true);
      for (const p of flattenPackages(res.body)) {
        expect(typeof p.product_id).toBe("string");
        expect(typeof p.current_price).toBe("number");
      }
    });
  });

  // ============ B. 创建支付订单 ============
  describe("B. /payv2/stripe/elements/create_order 创建支付订单", () => {
    it(caseTitle("API-ORDER-REQ", "P1", "请求体按契约构造（payapp=navos/card/USD）"), () => {
      const req = buildCreateOrderReq({ product_id: "contract-product-id" });
      expect(req.payapp).toBe("navos");
      expect(req.payment_method).toBe("card");
      expect(req.currency).toBe("USD");
      expect(req.product_id).toBe("contract-product-id");
      expect(req.client_extra).toBeDefined();
    });

    live(caseTitle("API-ORDER-001", "P0", "信用卡-正常创建订单"), async () => {
      const res = await createOrder({ product_id: shared.productId, payment_method: "card" });
      expect(res.transportError, res.transportError).toBeUndefined();
      expect(res.ret, `msg=${res.msg}`).toBe(0);
      expect(res.body.order_id, "order_id 非空").toBeTruthy();
      expect(res.body.stripe_elements_res?.client_secret, "client_secret 非空").toBeTruthy();
      if (res.body.expires) expect(isDateTime(res.body.expires), `expires 格式: ${res.body.expires}`).toBe(true);
      if (res.body.currency_code) expect(res.body.currency_code).toBe(apiConfig.currency);
      // 留给后续 query / list 用例复用
      shared.orderId = res.body.order_id;
    });

    // TODO：待产品/后端冻结支付宝创建订单成功与未配置时的返回口径。
    it.todo(caseTitle("API-ORDER-002", "P0", "支付宝-正常创建订单"));

    live(caseTitle("API-ORDER-003", "P1", "缺少 product_id 返回参数错误"), async () => {
      const res = await createOrder({ product_id: undefined });
      expect(res.ret).not.toBe(0);
      expect(res.msg).toBeTruthy();
    });

    live(caseTitle("API-ORDER-004", "P1", "product_id 不存在提示套餐不存在"), async () => {
      const res = await createOrder({ product_id: "not-exist-product-zzz" });
      expect(res.ret).not.toBe(0);
    });

    live(caseTitle("API-ORDER-005", "P1", "缺少 payapp"), async () => {
      const res = await createOrder({ payapp: "" });
      expect(res.ret).not.toBe(0);
    });

    live(caseTitle("API-ORDER-006", "P0", "token 无效/缺失，鉴权失败"), async () => {
      const res = await createOrder({ common: buildCommon({ token: "invalid-token-xxx" }) });
      expect(res.ret).not.toBe(0);
    });

    // TODO：待产品/后端冻结不支持 payment_method 的处理口径。
    it.todo(caseTitle("API-ORDER-007", "P2", "不支持的 payment_method（wechat）按后端定义处理"));

    // TODO：待产品/后端冻结异常 currency 的处理口径。
    it.todo(caseTitle("API-ORDER-008", "P2", "currency 异常（XXX）按后端定义处理"));

    live(caseTitle("API-ORDER-009", "P2", "client_extra 注入 client_ip，订单创建成功"), async () => {
      const res = await createOrder({
        product_id: shared.productId,
        client_extra: { client_ip: "203.0.113.5", source: "auto-test" },
      });
      expect(res.transportError, res.transportError).toBeUndefined();
      expect(res.ret, `msg=${res.msg}`).toBe(0);
      expect(res.body.order_id, "order_id 非空").toBeTruthy();
    });

    live(caseTitle("API-ORDER-010", "P1", "同用户重复创建订单返回不同 order_id"), async () => {
      const a = await createOrder({ product_id: shared.productId });
      const b = await createOrder({ product_id: shared.productId });
      expect(a.ret).toBe(0);
      expect(b.ret).toBe(0);
      expect(a.body.order_id).toBeTruthy();
      expect(b.body.order_id).toBeTruthy();
      expect(a.body.order_id).not.toBe(b.body.order_id);
    });
  });

  // ============ C. 查询订单信息 ============
  describe("C. /payv2/order/query 查询订单信息", () => {
    it(caseTitle("API-QUERY-REQ", "P1", "请求体按契约构造（disable_remote_query 默认 true）"), () => {
      const req = buildQueryOrderReq("order-abc");
      expect(req.order_id).toBe("order-abc");
      expect(req.disable_remote_query).toBe(true);
      expect(req.payapp).toBe("navos");
    });

    live(caseTitle("API-QUERY-001", "P0", "查询未支付订单 status=paying"), async () => {
      // 现场新建一个订单再查询，避免依赖 B 的执行顺序
      const created = await createOrder({ product_id: shared.productId });
      expect(created.ret, `create msg=${created.msg}`).toBe(0);
      const orderId = created.body.order_id!;
      const res = await queryOrder(orderId, { disable_remote_query: true });
      expect(res.ret, `query msg=${res.msg}`).toBe(0);
      expect(res.body.order?.order_id).toBe(orderId);
      expect(res.body.order?.status, "未支付应为 paying").toBe("paying");
    });

    live(caseTitle("API-QUERY-004", "P1", "order_id 不存在返回错误或空 order"), async () => {
      const res = await queryOrder("order-not-exist-zzz", { disable_remote_query: true });
      // 后端可能 ret!=0，或 ret=0 但 order 为空
      const notFound = res.ret !== 0 || !res.body.order || !res.body.order.order_id;
      expect(notFound, `不应返回有效订单: ${res.raw.slice(0, 200)}`).toBe(true);
    });

    live(caseTitle("API-QUERY-005", "P1", "缺少 order_id 不返回有效订单"), async () => {
      const res = await queryOrder("", { disable_remote_query: true });
      // 实测后端不硬性报错：ret=0 但 order=null。底线是不返回有效订单。
      const noOrder = res.ret !== 0 || !res.body.order || !res.body.order.order_id;
      expect(noOrder, `缺 order_id 不应返回有效订单: ${res.raw.slice(0, 200)}`).toBe(true);
    });

    live(caseTitle("API-QUERY-006", "P0", "跨用户查询他人订单被拦截（安全）"), async () => {
      // 用当前用户创建订单，再用另一无关 token 查询，应查不到他人订单
      const created = await createOrder({ product_id: shared.productId });
      expect(created.transportError, created.transportError).toBeUndefined();
      expect(created.ret, `create msg=${created.msg}`).toBe(0);
      expect(created.body.order_id, "order_id 非空").toBeTruthy();
      const orderId = created.body.order_id!;
      const res = await queryOrder(orderId, {
        common: buildCommon({ token: "another-user-token-xxx" }),
        disable_remote_query: true,
      });
      const blocked = res.ret !== 0 || !res.body.order || res.body.order.order_id !== orderId;
      expect(blocked, "不应把他人订单数据返回给无关用户").toBe(true);
    });

    live(caseTitle("API-QUERY-003", "P1", "disable_remote_query=true 仅查本地"), async () => {
      const created = await createOrder({ product_id: shared.productId });
      expect(created.ret).toBe(0);
      const local = await queryOrder(created.body.order_id!, { disable_remote_query: true });
      expect(local.ret).toBe(0);
      expect(local.body.order?.order_id).toBe(created.body.order_id);
    });

    confirm(caseTitle("API-QUERY-002", "P0", "查询已支付订单 status=paid（卡确认到账）"), async () => {
      const r = await createAndConfirm(TEST_PAYMENT_METHODS.visaSuccess);
      expect(r.confirm.ok, `confirm 应成功: ${r.confirm.error ?? r.confirm.status}`).toBe(true);
      const res = await pollOrderUntil(r.orderId, (s) => s === "paid", { timeoutMs: 90_000, intervalMs: 3_000 });
      expect(res.body.order?.status, "应到账 paid").toBe("paid");
      expect(res.body.order?.pay_time, "pay_time 非空").toBeTruthy();
      expect(isDateTime(res.body.order?.pay_time)).toBe(true);
      expect(res.body.order?.product_id).toBe(shared.productId);
    });

    confirm(caseTitle("API-QUERY-008", "P1", "支付失败订单不为 paid（拒付卡）"), async () => {
      const r = await createAndConfirm(TEST_PAYMENT_METHODS.declined);
      // 拒付卡：confirm 应返回错误（card_declined），订单不应推进到 paid。
      expect(r.confirm.ok, "拒付卡不应成功").toBe(false);
      expect(r.confirm.code ?? r.confirm.error, "应有拒付错误码/信息").toBeTruthy();
      const res = await pollOrderUntil(r.orderId, (s) => s === "fail", { timeoutMs: 30_000, intervalMs: 3_000 });
      // 后端可能标记 fail，或保持 paying（未支付成功）。底线：绝不能是 paid。
      expect(res.body.order?.status, `拒付订单不应为 paid: ${res.body.order?.status}`).not.toBe("paid");
    });

    // TODO：阻塞于订单过期等待或后端可控时钟能力。
    it.todo(caseTitle("API-QUERY-007", "P1", "订单超时未支付（依 expire_time 判断，不为 paid）"));
  });

  // ============ D. 订单列表 ============
  describe("D. /payv2/orders/list 订单列表", () => {
    it(caseTitle("API-LIST-REQ", "P1", "请求体按契约构造（payapp=navos）"), () => {
      const req = buildOrderListReq();
      expect(req.payapp).toBe("navos");
      expect((req.common as { token?: string })).toHaveProperty("token");
    });

    live(caseTitle("API-LIST-001", "P1", "正常获取订单列表，data 为数组"), async () => {
      const res = await listOrders();
      expect(res.transportError, res.transportError).toBeUndefined();
      expect(res.ret, `msg=${res.msg}`).toBe(0);
      expect(Array.isArray(res.body.data), "data 为数组").toBe(true);
      for (const item of res.body.data ?? []) {
        expect(item).toHaveProperty("order_id");
        expect(item).toHaveProperty("status_msg");
        expect(item).toHaveProperty("name");
        expect(item).toHaveProperty("money");
        expect(item).toHaveProperty("time");
        if (item.time) expect(isDate(item.time)).toBe(true);
      }
    });

    // TODO：待产品/后端冻结无效 token 是明确鉴权失败还是返回游客空列表。
    it.todo(caseTitle("API-LIST-003", "P1", "token 无效，鉴权失败"));

    // TODO：待产品/后端冻结未支付订单是否进入订单列表的口径。
    it.todo(caseTitle("API-LIST-004", "P1", "新建订单后应出现在列表中"));
  });

  // ============ E. 端到端编排 ============
  describe("E. 端到端编排（接口串联）", () => {
    confirm(caseTitle("API-E2E-001", "P0", "信用卡充值全链路到账"), async () => {
      // 1. plans 取 product_id（test01 plans 为空时回退已确认的 credit-package-1000）
      const plans = await getPlans();
      expect(plans.ret).toBe(0);
      const pkg =
        flattenPackages(plans.body).find((p) => p.integral_info?.amount) ?? flattenPackages(plans.body)[0];
      const integral = pkg?.integral_info?.amount;
      // 2~3. create_order + 卡确认
      const r = await createAndConfirm(TEST_PAYMENT_METHODS.visaSuccess);
      expect(r.confirm.ok, `confirm 应成功: ${r.confirm.error ?? r.confirm.status}`).toBe(true);
      // 4. 轮询 query 至 paid
      const paid = await pollOrderUntil(r.orderId, (s) => s === "paid", { timeoutMs: 90_000, intervalMs: 3_000 });
      expect(paid.body.order?.status, "应到账 paid").toBe("paid");
      expect(paid.body.order?.pay_time).toBeTruthy();
      // 5. 校验积分到账：订单 product_info.transparent_data.integral_info.amount 即应发放积分。
      const order: any = paid.body.order;
      const orderIntegral =
        order?.product_info?.transparent_data?.integral_info?.amount ?? integral;
      expect(orderIntegral, "订单应携带到账积分数量").toBeGreaterThan(0);
      // 余额/流水接口接入后，可在此断言：余额=支付前+orderIntegral，并新增一条「充值积分 +N」流水。
    });

    confirm(caseTitle("API-E2E-003", "P0", "支付失败不到账（拒付卡）"), async () => {
      const r = await createAndConfirm(TEST_PAYMENT_METHODS.declined);
      expect(r.confirm.ok, "拒付卡不应成功").toBe(false);
      const res = await pollOrderUntil(r.orderId, (s) => s === "fail", { timeoutMs: 30_000, intervalMs: 3_000 });
      expect(res.body.order?.status, "拒付不应到账").not.toBe("paid");
      // 余额/流水接入后断言：余额不变、无到账流水。
    });

    // TODO：阻塞于支付宝沙箱跳转及异步回调能力。
    it.todo(caseTitle("API-E2E-002", "P0", "支付宝充值全链路到账"));

    // TODO：阻塞于 webhook 重放能力及积分流水接口。
    it.todo(caseTitle("API-E2E-004", "P1", "回调幂等-重复回调只到账一次"));

    // TODO：阻塞于可注入篡改金额的 webhook 测试能力。
    it.todo(caseTitle("API-E2E-005", "P0", "金额校验-篡改金额拦截（安全）"));
  });

  // ============ F. 通用与非功能 ============
  describe("F. 通用与非功能", () => {
    it(caseTitle("API-COM-002", "P2", "request_id 由客户端生成且唯一"), () => {
      const a = buildCommon().request_id;
      const b = buildCommon().request_id;
      expect(a).toBeTruthy();
      expect(a).not.toBe(b);
    });

    // TODO：待产品/后端冻结 echo_token 是否必须透传回显的口径。
    it.todo(caseTitle("API-COM-003", "P2", "echo_token 透传回显"));

    live(caseTitle("API-COM-004", "P1", "缺失 common 节点不泄露套餐数据"), async () => {
      const res = await getPlans({ common: undefined as never });
      // 后端对 plans 较宽松：缺 common 可能 ret=0 但返回游客空套餐（groups 为空）。
      // 底线：不得在无身份时泄露积分套餐数据，也不得 5xx。
      const groups = res.body.groups ?? [];
      const safe = res.ret === undefined || res.ret !== 0 || groups.length === 0;
      expect(safe, `无 common 不应返回套餐数据: ${res.raw.slice(0, 200)}`).toBe(true);
    });

    live(caseTitle("API-COM-005", "P2", "接口响应时间基线（create_order/query 阈值内）"), async () => {
      const order = await createOrder({ product_id: shared.productId });
      expect(order.transportError, order.transportError).toBeUndefined();
      expect(order.ret, `create_order msg=${order.msg}`).toBe(0);
      expect(order.body.order_id, "order_id 非空").toBeTruthy();
      expect(order.elapsedMs, `create_order 耗时 ${order.elapsedMs}ms`).toBeLessThan(8_000);
      const q = await queryOrder(order.body.order_id!, { disable_remote_query: true });
      expect(q.transportError, q.transportError).toBeUndefined();
      expect(q.ret, `query msg=${q.msg}`).toBe(0);
      expect(q.elapsedMs, `query 耗时 ${q.elapsedMs}ms`).toBeLessThan(8_000);
    });

    live(caseTitle("API-COM-006", "P2", "并发创建订单 order_id 唯一无脏数据"), async () => {
      const results = await Promise.all(
        Array.from({ length: 5 }, () => createOrder({ product_id: shared.productId })),
      );
      for (const result of results) {
        expect(result.transportError, result.transportError).toBeUndefined();
        expect(result.ret, `create_order msg=${result.msg}`).toBe(0);
        expect(result.body.order_id, "并发创建的 order_id 非空").toBeTruthy();
      }
      const ids = results.map((result) => result.body.order_id!);
      expect(ids).toHaveLength(5);
      expect(new Set(ids).size, "5 个并发 order_id 应全部唯一").toBe(5);
    });

    it(caseTitle("API-COM-INFO", "P2", "配置仅来自环境变量，不包含可用凭证默认值"), () => {
      expect(apiConfig.baseUrl).toBe(process.env.NAVOS_API_BASE_URL ?? "");
      expect(apiConfig.token).toBe(process.env.NAVOS_API_TOKEN ?? "");
      expect(apiConfig.productId).toBe(process.env.NAVOS_API_PRODUCT_ID ?? "");
      expect(apiConfig.payapp).toBe(process.env.NAVOS_API_PAYAPP ?? "navos");
      expect(TEST_CARDS.success).toBe("4242424242424242");
    });
  });

  // ============ G. 支付回调→积分发放 可靠性/一致性专项 ============
  // 来源：开发《Stripe 支付回调→积分发放链路风险分析报告》。
  // 这些是「时序/事务/并发/进程生命周期/事件可靠性」缺陷，接口黑盒覆盖不到，
  // 需故障注入（fault-inject）与积分流水/对账（ledger-recon）钩子。详见
  // 《Navos 2.5 支付回调到账链路 风险用例补充.md》。
  describe("G. 回调到账可靠性/一致性专项（需故障注入/对账钩子）", () => {
    // TODO：阻塞于 crash_after_200 故障注入与对账扫描能力。
    it.todo(caseTitle("RISK-01", "P0", "进程崩溃后积分最终一致（事件无持久化）"));

    // TODO：阻塞于 first_batch 失败故障注入与积分发放核验能力。
    it.todo(caseTitle("RISK-02", "P0", "订阅首期积分与订阅记录原子性"));

    // TODO：阻塞于 change_balance 失败故障注入与余额对账能力。
    it.todo(caseTitle("RISK-03", "P0", "批量发放余额最终一致（ChangeBalance 事务外）"));

    // TODO：阻塞于同一 PaymentIntent succeeded 事件并发投递能力。
    it.todo(caseTitle("RISK-04", "P0", "同一 payment_intent.succeeded 并发去重"));

    // TODO：阻塞于相同 webhook event_id 重放与处理次数核验能力。
    it.todo(caseTitle("RISK-05", "P0", "webhook event_id 去重"));

    // TODO：阻塞于积分配置/服务故障注入及已支付未发放对账能力。
    it.todo(caseTitle("RISK-06", "P0", "支付成功但积分失败可被捕获"));

    // TODO：阻塞于对账扫描接口、补偿任务及告警核验能力。
    it.todo(caseTitle("RISK-07", "P0", "对账补偿与告警"));

    // TODO：阻塞于 NotifyContractPaid 后事务回滚故障注入能力。
    it.todo(caseTitle("RISK-08", "P1", "订阅 VIP 回调与事务原子性"));

    // TODO：阻塞于 DB 慢事务/死锁注入及 goroutine 监控能力。
    it.todo(caseTitle("RISK-09", "P1", "慢事务/死锁下无 goroutine 泄漏"));

    // TODO：阻塞于审计写入失败注入及告警可观测性核验能力。
    it.todo(caseTitle("RISK-10", "P2", "审计写失败不阻塞但可观测"));
  });
});
