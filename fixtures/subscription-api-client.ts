import {
  apiConfig,
  buildCommon,
  flattenPackages,
  postJson,
  type ApiResult,
  type CommonNode,
  type PlanPackage,
  type PlansReq,
  type PlansResp,
  type RespCommon,
} from "./api-client.ts";

export const SUBSCRIPTION_SCENE = "navos_vip_subscribe";
export const SUBSCRIPTION_GROUP_ID = 998;

const CONTRACT_ID_PATTERN = /^ct\d{12}(\d{6})\d{8}$/;

/** 提取 generateContractID 写入的 uid % 1,000,000 分片。 */
export function extractContractUidShard(contractId: string): string | null {
  return CONTRACT_ID_PATTERN.exec(contractId)?.[1] ?? null;
}

/** 使用 BigInt，避免 19 位 UID 经过 Number 后丢失精度。 */
export function extractUidShard(uid: string): string | null {
  if (!/^\d+$/.test(uid)) return null;
  return (BigInt(uid) % 1_000_000n).toString().padStart(6, "0");
}

/**
 * 仅判断 ID 编码分片是否匹配；最终访问控制仍以服务端 QueryContract 的 UID 校验为准。
 */
export function contractBelongsToUid(contractId: string, uid: string): boolean | null {
  const contractShard = extractContractUidShard(contractId);
  const uidShard = extractUidShard(uid);
  return contractShard && uidShard ? contractShard === uidShard : null;
}

export interface IntegralSubscriptionInfo {
  amount_per_period: number;
  period_type: string;
  period_interval: number;
  total_periods: number;
}

export interface SubscriptionPlan extends PlanPackage {
  plan_id?: string;
  contract_able?: number;
  integral_subscription_info?: IntegralSubscriptionInfo;
}

export interface SubscriptionPlansResp extends PlansResp {
  groups?: Array<{ group_code: string; packages: SubscriptionPlan[] }>;
}

export function buildSubscriptionPlansReq(
  override: Partial<PlansReq> = {},
): PlansReq {
  return {
    common: buildCommon(),
    show: [SUBSCRIPTION_GROUP_ID],
    scene: SUBSCRIPTION_SCENE,
    is_continuous: 1,
    vip_group: "",
    ...override,
  };
}

export function getSubscriptionPlans(
  override: Partial<PlansReq> = {},
): Promise<ApiResult<SubscriptionPlansResp>> {
  return postJson<SubscriptionPlansResp>(
    "/vippackage/settings/plans",
    buildSubscriptionPlansReq(override),
  );
}


export function flattenSubscriptionPlans(
  resp: SubscriptionPlansResp,
): SubscriptionPlan[] {
  return flattenPackages(resp) as SubscriptionPlan[];
}

export interface ContractPlanView {
  contract_id?: string;
  product_id: string;
  name: string;
  integral: number;
  period_unit: string;
}

export interface ContractPlanContextReq {
  common: CommonNode;
  scene: string;
  is_continuous: number;
}

export interface ContractPlanContextResp {
  resp_common: RespCommon;
  current_plan?: ContractPlanView | null;
  upgradable_plans?: ContractPlanView[];
}

export function buildContractPlanContextReq(
  override: Partial<ContractPlanContextReq> = {},
): ContractPlanContextReq {
  return {
    common: buildCommon(),
    scene: SUBSCRIPTION_SCENE,
    is_continuous: 1,
    ...override,
  };
}

export function getContractPlanContext(
  override: Partial<ContractPlanContextReq> = {},
): Promise<ApiResult<ContractPlanContextResp>> {
  return postJson<ContractPlanContextResp>(
    "/userinfo/contract/plan_context",
    buildContractPlanContextReq(override),
  );
}

export type ContractStatus = "signed" | "signing" | "cancel" | "unknown" | string;

export interface ContractDetail {
  contract_id: string;
  status: ContractStatus;
  plan_id?: string;
  goods_title?: string;
  next_pay_time?: string;
  last_pay_time?: string;
  sign_time?: string;
  cancel_time?: string;
  pay_num?: number;
}

export interface QueryContractReq {
  common: CommonNode;
  payapp: string;
  contract_id: string;
}

export interface QueryContractResp {
  resp_common: RespCommon;
  contract?: ContractDetail | null;
}

export function buildQueryContractReq(
  contractId: string,
  override: Partial<QueryContractReq> = {},
): QueryContractReq {
  return {
    common: buildCommon(),
    payapp: apiConfig.payapp,
    contract_id: contractId,
    ...override,
  };
}

export function queryContract(
  contractId: string,
  override: Partial<QueryContractReq> = {},
): Promise<ApiResult<QueryContractResp>> {
  return postJson<QueryContractResp>(
    "/payv2/contract/query",
    buildQueryContractReq(contractId, override),
  );
}


export interface StripeDowngradeStatusResp {
  resp_common: RespCommon;
  has_pending_downgrade: boolean;
  contract_id?: string;
  type?: string;
  old_plan_id?: string;
  new_plan_id?: string;
  effective_time?: string;
}

export type StripeDowngradeSnapshot = Pick<
  StripeDowngradeStatusResp,
  "has_pending_downgrade" | "new_plan_id"
>;

export function queryStripeDowngradeStatus(
  common: CommonNode = buildCommon(),
): Promise<ApiResult<StripeDowngradeStatusResp>> {
  return postJson<StripeDowngradeStatusResp>(
    "/payv2/stripe/contract/downgrade/status",
    { common },
  );
}

function parseDateTime(value?: string): number | null {
  if (!value) return null;
  const millis = new Date(value.replace(" ", "T")).getTime();
  return Number.isNaN(millis) ? null : millis;
}

/**
 * 与产品 useSubscriptionStatus 保持一致：
 * - cancel_time 晚于 sign_time 视为旧路径已取消；1999 哨兵值不得误判。
 * - 有待生效降级且 new_plan_id 为空，表示降级到免费，即关闭自动续费。
 */
export function isCanceledSubscription(
  contract?: ContractDetail | null,
  downgrade?: StripeDowngradeSnapshot | null,
): boolean {
  const cancelMillis = parseDateTime(contract?.cancel_time);
  const signMillis = parseDateTime(contract?.sign_time);
  const canceledByTime = cancelMillis !== null
    && signMillis !== null
    && cancelMillis > signMillis;
  const canceledByFreeDowngrade = Boolean(
    downgrade?.has_pending_downgrade && !downgrade.new_plan_id,
  );
  return canceledByTime || canceledByFreeDowngrade;
}

export function isSubscriptionAutoRenewing(
  contract?: ContractDetail | null,
  downgrade?: StripeDowngradeSnapshot | null,
): boolean {
  return contract?.status === "signed"
    && !isCanceledSubscription(contract, downgrade);
}


export interface CreateSubscriptionCheckoutSessionReq {
  common: CommonNode;
  payapp: string;
  plan_id?: string;
  success_url?: string;
  cancel_url?: string;
}

export interface CreateSubscriptionCheckoutSessionResp {
  resp_common: RespCommon;
  contract_id?: string;
  session_id?: string;
  url?: string;
  expires?: string;
}

/**
 * 构造订阅 Checkout Session 请求。此 builder 可在 L1 使用；
 * 真正调用会创建预合约，必须放在显式 mutation 门禁之后。
 */
export function buildCreateSubscriptionCheckoutSessionReq(
  override: Partial<CreateSubscriptionCheckoutSessionReq> = {},
): CreateSubscriptionCheckoutSessionReq {
  const webBaseUrl = apiConfig.webBaseUrl;
  return {
    common: buildCommon(),
    payapp: apiConfig.payapp,
    plan_id: apiConfig.subscriptionPlanId || undefined,
    success_url: webBaseUrl
      ? `${webBaseUrl}/stripe/checkout/success?session_id={CHECKOUT_SESSION_ID}`
      : undefined,
    cancel_url: webBaseUrl
      ? `${webBaseUrl}/stripe/checkout/cancel`
      : undefined,
    ...override,
  };
}

export function createSubscriptionCheckoutSession(
  override: Partial<CreateSubscriptionCheckoutSessionReq> = {},
): Promise<ApiResult<CreateSubscriptionCheckoutSessionResp>> {
  return postJson<CreateSubscriptionCheckoutSessionResp>(
    "/payv2/stripe/contract/checkout_session/create",
    buildCreateSubscriptionCheckoutSessionReq(override),
  );
}
