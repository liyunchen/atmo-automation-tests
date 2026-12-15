/**
 * Navos 2.5 积分支付接口客户端。
 *
 * 所有环境相关值均由环境变量注入；仓库不提供可用凭证、测试服地址或套餐默认值。
 * L3 真实接口测试必须先通过 `npm run preflight -- L3`。
 */

export const apiConfig = {
  baseUrl: (process.env.NAVOS_API_BASE_URL ?? "").replace(/\/+$/, ""),
  token: process.env.NAVOS_API_TOKEN ?? "",
  uid: process.env.NAVOS_API_UID ?? "",
  productId: process.env.NAVOS_API_PRODUCT_ID ?? "",
  payapp: process.env.NAVOS_API_PAYAPP ?? "navos",
  currency: process.env.NAVOS_API_CURRENCY ?? "USD",
  timeoutMs: Number(process.env.NAVOS_API_TIMEOUT_MS ?? 15000),
  authorization: process.env.NAVOS_API_AUTHORIZATION ?? "",
  grayKey: process.env.NAVOS_API_GRAY_KEY ?? "",
  origin: process.env.NAVOS_API_ORIGIN ?? "",
  referer: process.env.NAVOS_API_REFERER ?? "",
  appId: process.env.NAVOS_API_APP_ID ?? "",
  openId: process.env.NAVOS_API_OPEN_ID ?? "",
  deviceId: process.env.NAVOS_API_DEVICE_ID ?? "",
  platform: process.env.NAVOS_API_PLATFORM,
  lang: process.env.NAVOS_API_LANG ?? "",
  version: process.env.NAVOS_API_VERSION ?? "",
  vipVersion: process.env.NAVOS_API_VIP_VERSION ?? "",
  channel: process.env.NAVOS_API_CHANNEL ?? "",
  tryno: process.env.NAVOS_API_TRYNO ?? "",
  oemid: process.env.NAVOS_API_OEMID ?? "",
  subscriptionPlanId: process.env.NAVOS_API_SUBSCRIPTION_PLAN_ID ?? "",
  contractId: process.env.NAVOS_API_CONTRACT_ID ?? "",
  expectSignedContract: ["1", "true"].includes(
    (process.env.NAVOS_API_EXPECT_SIGNED ?? "").toLowerCase(),
  ),
  expectContractCancelTime: ["1", "true"].includes(
    (process.env.NAVOS_API_EXPECT_CANCEL_TIME ?? "").toLowerCase(),
  ),
  webBaseUrl: (process.env.NAVOS_WEB_BASE_URL ?? "").replace(/\/+$/, ""),
};

export const STRIPE_PUBLISHABLE_KEY = process.env.NAVOS_STRIPE_PK ?? "";

export const TEST_CARDS = {
  success: "4242424242424242",
  decline: "4000000000000002",
  threeDS: "4000002500003155",
  insufficientFunds: "4000000000009995",
} as const;

// ---- 公共结构 ----

export interface CommonNode {
  token?: string;
  app_id?: string;
  uid?: string;
  open_id?: string;
  request_id?: string;
  echo_token?: string;
  channel?: string;
  tryno?: string;
  version?: string;
  vip_version?: string;
  device_id?: string;
  platform?: string;
  lang?: string;
  oemid?: string;
}

export interface RespCommon {
  ret: number;
  msg: string;
  request_id?: string;
  retry_ms?: number;
  echo_token?: string;
}

export interface ApiResult<T = unknown> {
  /** HTTP 状态码 */
  httpStatus: number;
  /** 解析后的响应体（JSON） */
  body: T & { resp_common?: RespCommon };
  /** resp_common.ret，便于断言；解析失败为 undefined */
  ret: number | undefined;
  /** resp_common.msg */
  msg: string;
  /** 原始文本（调试用） */
  raw: string;
  /** 网络/解析层错误信息（请求成功则为 undefined） */
  transportError?: string;
  /** 往返耗时 ms */
  elapsedMs: number;
}

let reqSeq = 0;

/** 生成可追踪的 request_id。 */
export function nextRequestId(prefix = "auto"): string {
  reqSeq += 1;
  return `${prefix}-${Date.now()}-${reqSeq}`;
}

/** 构造 common 节点；传入 override 可覆盖/置空任意字段（置空用 "" 即可）。 */
export function buildCommon(override: Partial<CommonNode> = {}): CommonNode {
  const base: CommonNode = {
    token: apiConfig.token,
    uid: apiConfig.uid || undefined,
    open_id: apiConfig.openId || undefined,
    app_id: apiConfig.appId || undefined,
    version: apiConfig.version || "2.5.0",
    vip_version: apiConfig.vipVersion || undefined,
    platform: apiConfig.platform ?? "web",
    lang: apiConfig.lang || "zhCN",
    device_id: apiConfig.deviceId || "auto-test-device",
    channel: apiConfig.channel || undefined,
    tryno: apiConfig.tryno || undefined,
    oemid: apiConfig.oemid || undefined,
    request_id: nextRequestId(),
  };
  return { ...base, ...override };
}

export interface ApiHeaderOverrides {
  authorization?: string;
  grayKey?: string;
  origin?: string;
  referer?: string;
}

/** 构造转发层请求头；空值不发送，避免把未配置字段伪装成有效凭证。 */
export function buildApiHeaders(
  overrides: ApiHeaderOverrides = {},
): Record<string, string> {
  const authorization = overrides.authorization ?? apiConfig.authorization;
  const grayKey = overrides.grayKey ?? apiConfig.grayKey;
  const origin = overrides.origin ?? apiConfig.origin;
  const referer = overrides.referer ?? apiConfig.referer;
  return {
    Accept: "application/json, text/plain, */*",
    "Accept-Language": "zh-CN",
    "Content-Type": "application/json",
    ...(authorization ? { Authorization: authorization } : {}),
    ...(grayKey ? { "X-Cf-Gray-Key": grayKey } : {}),
    ...(origin ? { Origin: origin } : {}),
    ...(referer ? { Referer: referer } : {}),
  };
}

/**
 * 统一 POST JSON。即使后端返回非 0 或非 2xx 也不抛异常，
 * 而是把信息收敛进 ApiResult，方便反向用例断言 ret!=0。
 * 仅网络层失败（DNS/超时/连接拒绝）时记到 transportError。
 */
export async function postJson<T = any>(path: string, payload: unknown): Promise<ApiResult<T>> {
  if (!apiConfig.baseUrl) {
    throw new Error("NAVOS_API_BASE_URL 未配置；真实 API 测试必须先通过 L3 preflight");
  }
  const url = `${apiConfig.baseUrl}${path.startsWith("/") ? path : `/${path}`}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), apiConfig.timeoutMs);
  const startedAt = Date.now();
  try {
    const resp = await fetch(url, {
      method: "POST",
      headers: buildApiHeaders(),
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    const raw = await resp.text();
    const elapsedMs = Date.now() - startedAt;
    let body: any = {};
    try {
      body = raw ? JSON.parse(raw) : {};
    } catch {
      return {
        httpStatus: resp.status,
        body: {} as any,
        ret: undefined,
        msg: "",
        raw,
        transportError: `响应不是合法 JSON: ${raw.slice(0, 200)}`,
        elapsedMs,
      };
    }
    const respCommon: RespCommon | undefined = body?.resp_common;
    return {
      httpStatus: resp.status,
      body,
      ret: respCommon?.ret,
      msg: respCommon?.msg ?? "",
      raw,
      elapsedMs,
    };
  } catch (err) {
    return {
      httpStatus: 0,
      body: {} as any,
      ret: undefined,
      msg: "",
      raw: "",
      transportError: err instanceof Error ? `${err.name}: ${err.message}` : String(err),
      elapsedMs: Date.now() - startedAt,
    };
  } finally {
    clearTimeout(timer);
  }
}

// ---- 接口 1：套餐列表 ----

export interface PlansReq {
  common: CommonNode;
  show?: number[];
  scene?: string;
  is_continuous?: number;
  vip_group?: string;
  [k: string]: unknown;
}

export interface PlanPackage {
  id: number;
  product_id: string;
  currency: string;
  scene: string;
  current_price: number;
  integral_info?: { amount: number };
  [k: string]: unknown;
}

export interface PlansResp {
  resp_common: RespCommon;
  payapp?: string;
  groups?: Array<{ group_code: string; packages: PlanPackage[] }>;
  server_time?: number;
}

export function buildPlansReq(override: Partial<PlansReq> = {}): PlansReq {
  return {
    common: buildCommon(),
    show: [5],
    scene: "credit_purchase",
    is_continuous: 0,
    vip_group: "",
    ...override,
  };
}

export function getPlans(override: Partial<PlansReq> = {}): Promise<ApiResult<PlansResp>> {
  return postJson<PlansResp>("/vippackage/settings/plans", buildPlansReq(override));
}

/** 从套餐响应里摊平所有 package，便于查找。 */
export function flattenPackages(resp: PlansResp): PlanPackage[] {
  return (resp.groups ?? []).flatMap((g) => g.packages ?? []);
}

// ---- 接口 2：创建订单 ----

export interface CreateOrderReq {
  common: CommonNode;
  payapp: string;
  product_id?: string;
  payment_method?: string;
  currency?: string;
  client_extra?: Record<string, unknown>;
  extra_param?: Record<string, unknown>;
  [k: string]: unknown;
}

export interface CreateOrderResp {
  resp_common: RespCommon;
  order_id?: string;
  expires?: string;
  fee?: number;
  amount?: string;
  currency_code?: string;
  local_country?: string;
  stripe_elements_res?: { client_secret: string };
}

export function buildCreateOrderReq(override: Partial<CreateOrderReq> = {}): CreateOrderReq {
  return {
    common: buildCommon(),
    payapp: apiConfig.payapp,
    product_id: apiConfig.productId,
    payment_method: "card",
    currency: apiConfig.currency,
    client_extra: { client_ip: "1.2.3.4" },
    ...override,
  };
}

export function createOrder(override: Partial<CreateOrderReq> = {}): Promise<ApiResult<CreateOrderResp>> {
  return postJson<CreateOrderResp>("/payv2/stripe/elements/create_order", buildCreateOrderReq(override));
}

// ---- 接口 3：查询订单 ----

export interface QueryOrderReq {
  common: CommonNode;
  payapp: string;
  order_id?: string;
  disable_remote_query?: boolean;
  [k: string]: unknown;
}

export type OrderStatus = "paid" | "paying" | "fail" | "refund" | "in_grace_period" | string;

export interface OrderInfo {
  uid: number;
  order_id: string;
  platform_trade_no?: string;
  platform?: string;
  pay_type?: string;
  status: OrderStatus;
  product_id?: string;
  goods_title?: string;
  fee?: number;
  fee_type?: string;
  create_time?: string;
  pay_time?: string;
  refund_time?: string;
  payapp?: string;
}

export interface QueryOrderResp {
  resp_common: RespCommon;
  order?: OrderInfo;
}

export function buildQueryOrderReq(orderId: string, override: Partial<QueryOrderReq> = {}): QueryOrderReq {
  return {
    common: buildCommon(),
    payapp: apiConfig.payapp,
    order_id: orderId,
    disable_remote_query: true,
    ...override,
  };
}

export function queryOrder(orderId: string, override: Partial<QueryOrderReq> = {}): Promise<ApiResult<QueryOrderResp>> {
  return postJson<QueryOrderResp>("/payv2/order/query", buildQueryOrderReq(orderId, override));
}

// ---- 接口 4：订单列表 ----

export interface OrderListItem {
  order_type: string;
  order_id: string;
  status_msg: string;
  name: string;
  money: string;
  time: string;
}

export interface OrderListResp {
  resp_common: RespCommon;
  data?: OrderListItem[];
}

export function buildOrderListReq(override: Record<string, unknown> = {}) {
  return {
    common: buildCommon(),
    payapp: apiConfig.payapp,
    ...override,
  };
}

export function listOrders(override: Record<string, unknown> = {}): Promise<ApiResult<OrderListResp>> {
  return postJson<OrderListResp>("/payv2/orders/list", buildOrderListReq(override));
}

// ---- 通用断言工具 ----

/** yyyy-mm-dd hh:mm:ss */
export function isDateTime(s: unknown): boolean {
  return typeof s === "string" && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(s);
}

/** yyyy-mm-dd（订单列表 time 字段） */
export function isDate(s: unknown): boolean {
  return typeof s === "string" && /^\d{4}-\d{2}-\d{2}/.test(s);
}

/**
 * 轮询查询订单直到命中目标状态或超时。
 * 返回最后一次 ApiResult。
 */
export async function pollOrderUntil(
  orderId: string,
  predicate: (status: OrderStatus | undefined) => boolean,
  options: { timeoutMs?: number; intervalMs?: number; disableRemoteQuery?: boolean } = {},
): Promise<ApiResult<QueryOrderResp>> {
  const timeoutMs = options.timeoutMs ?? 30_000;
  const intervalMs = options.intervalMs ?? 3_000;
  const start = Date.now();
  let last = await queryOrder(orderId, { disable_remote_query: options.disableRemoteQuery ?? false });
  while (Date.now() - start < timeoutMs) {
    if (last.ret === 0 && predicate(last.body.order?.status)) return last;
    await new Promise((r) => setTimeout(r, intervalMs));
    last = await queryOrder(orderId, { disable_remote_query: options.disableRemoteQuery ?? false });
  }
  return last;
}
