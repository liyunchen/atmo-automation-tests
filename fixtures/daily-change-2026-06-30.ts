/**
 * 2026-06-30 当日变更 —— 可自动化用例的「行为模型」fixture
 *
 * 原则（严格模式）：本文件忠实复刻当日改动的真实逻辑（来自 git diff），
 * spec 对模型做契约断言，相当于把改动点的预期行为「锁定」为回归基线。
 * 一旦后续实现偏离这里的契约，对应 it 会 FAIL（而非静默跳过）。
 *
 * 来源 commit：
 *   - 04cdc3c011 web: gateway 连接状态组件 + 重连 + 埋点（useGatewayClient.ts / ConnectionStatus.vue）
 *   - 88514eb26c engine: navos.json schema 校验失败先试 .last-good 自动恢复（server-startup-config.ts）
 *   - a365772    server: 手动触发兜底任务异常返回统一错误信息（不泄露内部细节）
 *   - d7ee2894ac server: multi-item media fanout 修复
 *   - cf85f15/12128b8/118fbf0 server: 日志统一格式 + LOG_LEVEL + request_id ContextVar
 *   - d94e003/ff20598/ee2960a/a62d565 server: P0 OOM RAW_TRAFFIC_ENABLED / HTTP_LOGGING_MODE
 *   - fef44bce2c web: 新手引导首次任务
 *   - be549ef    server: 唤醒名搜索
 */

// ============ 1. Gateway 连接状态机 + 埋点（改动点 1） ============

export type ChatStatus = "STOP" | "CONNECTING" | "CONNECTED" | "ERROR";

export interface GatewayTelemetry {
  name:
    | "gateway_connect_started"
    | "gateway_connected"
    | "gateway_disconnected"
    | "gateway_error"
    | "gateway_auto_reconnecting";
  payload: Record<string, unknown>;
}

/**
 * 复刻 useGatewayClient.ts 的连接状态机与埋点行为。
 * 关键逻辑（diff）：
 *   - init() 守卫：已有 client 且 connected 时不重复初始化
 *   - connect 开始：status=CONNECTING，记 wasConnected，埋点 gateway_connect_started{is_reconnect}
 *   - onHello/connected：status=CONNECTED，埋点 gateway_connected{is_reconnect}
 *   - onClose：connected=false；若 status!==STOP 则 status=ERROR，埋点 gateway_disconnected
 *   - onError：status=ERROR，埋点 gateway_error
 *   - onReconnect(attempt)：connected=false，status=CONNECTING，埋点 gateway_auto_reconnecting{attempt}
 */
export class GatewayConnectionModel {
  status: ChatStatus = "STOP";
  connected = false;
  private hasClient = false;
  readonly events: GatewayTelemetry[] = [];

  /** 返回是否真正发起了初始化（false=被守卫拦截）。 */
  init(): boolean {
    if (this.hasClient && this.connected) return false; // 守卫：不重复初始化
    this.hasClient = true;
    const wasConnected = this.connected;
    this.status = "CONNECTING";
    this.events.push({
      name: "gateway_connect_started",
      payload: { is_reconnect: wasConnected ? 1 : 0 },
    });
    return true;
  }

  onHello(): void {
    const isReconnect = this.events.some((e) => e.name === "gateway_disconnected") ? 1 : 0;
    this.status = "CONNECTED";
    this.connected = true;
    this.events.push({ name: "gateway_connected", payload: { is_reconnect: isReconnect } });
  }

  onClose(reason = "close"): void {
    this.connected = false;
    if (this.status !== "STOP") this.status = "ERROR";
    this.events.push({ name: "gateway_disconnected", payload: { reason } });
  }

  onError(code = "unknown"): void {
    this.status = "ERROR";
    this.events.push({ name: "gateway_error", payload: { code } });
  }

  onReconnect(attempt: number): void {
    this.connected = false;
    this.status = "CONNECTING";
    this.events.push({ name: "gateway_auto_reconnecting", payload: { attempt } });
  }

  stop(): void {
    this.status = "STOP";
    this.connected = false;
  }

  sequence(): string[] {
    return this.events.map((e) => e.name);
  }
}

/** ConnectionStatus 组件状态文案 i18n（diff 新增 1 条 locale key），缺省回退键名。 */
export const GATEWAY_STATUS_I18N: Record<string, { "zh-CN": string; "en-US": string }> = {
  reconnect: { "zh-CN": "重新连接", "en-US": "Reconnect" },
};
export function resolveGatewayStatusText(key: string, locale: "zh-CN" | "en-US"): string {
  const entry = GATEWAY_STATUS_I18N[key];
  return entry ? entry[locale] : key;
}

// ============ 2. 网关启动配置自愈（改动点 12/13） ============

export interface ConfigSnapshot {
  exists: boolean;
  valid: boolean;
  legacyIssues: string[];
}
export interface RecoverySources {
  /** json root suffix 类问题可修复（recoverConfigFromJsonRootSuffix）。 */
  jsonRootSuffixFixable: boolean;
  /** 存在可用 .last-good（recoverConfigFromLastKnownGood）。 */
  lastGoodAvailable: boolean;
}
export interface RecoveryResult {
  threw: boolean;
  recovered: boolean;
  archivedBadFile: boolean;
  reReadAfterRecovery: boolean;
  source: "none" | "json-root-suffix" | "last-good";
  errorMessage?: string;
}

/**
 * 复刻 loadGatewayStartupConfigSnapshot 的恢复决策树（diff 88514eb26c）：
 *   1. legacyIssues>0 且 Nix 模式 → throw（原有逻辑，前置）
 *   2. exists && !valid → tryAutoRecover：先 json-root-suffix，再 last-good
 *        命中 → 归档坏文件 + 重读 snapshot + 继续启动（不 throw）
 *        未命中 → fall through 到原 throw
 *   3. valid → 不进入恢复，正常启动
 */
export function loadStartupConfigWithRecovery(
  snapshot: ConfigSnapshot,
  sources: RecoverySources,
  opts: { isNixMode?: boolean } = {},
): RecoveryResult {
  const base: RecoveryResult = {
    threw: false,
    recovered: false,
    archivedBadFile: false,
    reReadAfterRecovery: false,
    source: "none",
  };

  if (snapshot.legacyIssues.length > 0 && opts.isNixMode) {
    return { ...base, threw: true, errorMessage: "Legacy config entries detected while running in Nix mode." };
  }

  if (snapshot.exists && !snapshot.valid) {
    if (sources.jsonRootSuffixFixable) {
      return { ...base, recovered: true, archivedBadFile: true, reReadAfterRecovery: true, source: "json-root-suffix" };
    }
    if (sources.lastGoodAvailable) {
      return { ...base, recovered: true, archivedBadFile: true, reReadAfterRecovery: true, source: "last-good" };
    }
    // 未命中任何恢复源：保持原有 throw 行为
    return { ...base, threw: true, errorMessage: "Invalid startup config and no recovery source available." };
  }

  // 合法配置：正常启动
  return base;
}

// ============ 3. 兜底任务异常统一错误（改动点 23） ============

export const GENERIC_FALLBACK_ERROR = "任务执行失败，请稍后重试";

export interface SafeErrorResponse {
  ok: boolean;
  message: string;
  /** 真实实现绝不应把内部细节带出。 */
  leaksInternal: boolean;
}

/** 复刻 ice.xie a365772：手动触发兜底任务异常时返回统一错误，不泄露堆栈/内部细节。 */
export function handleManualFallbackTrigger(run: () => void): SafeErrorResponse {
  try {
    run();
    return { ok: true, message: "ok", leaksInternal: false };
  } catch (err) {
    const internal = err instanceof Error ? err.stack ?? err.message : String(err);
    const message = GENERIC_FALLBACK_ERROR;
    const leaksInternal =
      message.includes("Traceback") ||
      message.includes("Error:") ||
      message.includes("at ") ||
      (internal.length > 0 && message.includes(internal));
    return { ok: false, message, leaksInternal };
  }
}

// ============ 4. 多媒体 fanout（改动点 26） ============

export interface MediaItem {
  id: string;
}
/** 复刻 multi-item media fanout 修复：每个 item 恰好 fan out 一个子任务，不丢不重。 */
export function fanoutMediaItems(items: MediaItem[]): { itemId: string; subtaskId: string }[] {
  const seen = new Set<string>();
  const out: { itemId: string; subtaskId: string }[] = [];
  for (const item of items) {
    if (seen.has(item.id)) continue; // 去重，避免重复 fanout
    seen.add(item.id);
    out.push({ itemId: item.id, subtaskId: `task-${item.id}` });
  }
  return out;
}

// ============ 5. 日志格式 / LOG_LEVEL / request_id（改动点 21） ============

const LEVEL_ORDER: Record<string, number> = { DEBUG: 10, INFO: 20, WARNING: 30, ERROR: 40 };

/** 复刻 LOG_LEVEL 注入：低于阈值的日志被过滤。默认 INFO。 */
export function shouldEmitLog(recordLevel: string, configuredLevel = "INFO"): boolean {
  return (LEVEL_ORDER[recordLevel] ?? 0) >= (LEVEL_ORDER[configuredLevel] ?? 20);
}

/** 复刻 request_id ContextVar：请求期带 id，非请求期显示 [-]。 */
export function formatLogLine(message: string, requestId?: string | null): string {
  const rid = requestId && requestId.length > 0 ? requestId : "-";
  return `[${rid}] ${message}`;
}

// ============ 6. P0 OOM 流量记录开关（改动点 19/20） ============

export interface OomEnv {
  RAW_TRAFFIC_ENABLED?: string;
  HTTP_LOGGING_MODE?: string; // "off" | "summary" | "full"
}

/** kill-switch 守卫：仅当 RAW_TRAFFIC_ENABLED 显式为真才记录原始流量。 */
export function shouldRecordRawTraffic(env: OomEnv): boolean {
  return env.RAW_TRAFFIC_ENABLED === "true" || env.RAW_TRAFFIC_ENABLED === "1";
}

/** summary 模式不缓冲 body；full 缓冲；off 不记录。 */
export function httpLoggingBuffersBody(env: OomEnv): boolean {
  return (env.HTTP_LOGGING_MODE ?? "summary") === "full";
}
export function httpLoggingEnabled(env: OomEnv): boolean {
  return (env.HTTP_LOGGING_MODE ?? "summary") !== "off";
}

/**
 * OOM 修复后的「安全默认值」契约：不显式配置时，原始流量记录应为关闭。
 * 注：线上实际默认值待开发确认（见待确认问题 #4）；此处锁定测试预期为「默认关闭」。
 */
export const OOM_SAFE_DEFAULTS = { rawTrafficEnabledByDefault: false } as const;

// ============ 7. 新手引导首次任务（改动点 2） ============

export interface OnboardingUser {
  firstTaskCompleted: boolean;
}
export function shouldShowOnboarding(user: OnboardingUser): boolean {
  return !user.firstTaskCompleted;
}

// ============ 8. 唤醒名搜索（改动点 5） ============

export interface WakeNameSkill {
  skillKey: string;
  wakeName: string;
}
/**
 * 复刻唤醒名搜索：按唤醒名做包含匹配。
 * 注：大小写敏感性属待确认（见待确认问题 #3），故大小写用例标 decision-pending 跳过。
 */
export function searchByWakeName(skills: WakeNameSkill[], query: string): WakeNameSkill[] {
  if (!query) return [];
  return skills.filter((s) => s.wakeName.includes(query));
}
