/**
 * 2026-07-20 当日变更 —— 可自动化用例的「行为模型」fixture（契约层）
 *
 * 原则（严格模式）：本文件忠实复刻当日改动的真实逻辑（来自 git diff），
 * spec 对模型做契约断言，把改动点的预期行为「锁定」为回归基线。
 * 一旦后续实现偏离这里的契约，对应 it 会 FAIL（而非静默跳过）。
 *
 * 注意：本工程使用 vitest ^1.6.0（兼容本机 Node 18）；仓内工程用 vitest 4 需 Node ≥20.12，
 *       本机无法直接跑，故这里以「仓外契约模型」承载可信度低于仓内真单测（见真测报告）。
 *
 * 来源 commit（navos-mind / release/260720 / release/20260720）：
 *   - e62dbf740a web(fix): 定时任务编辑页正确回填 5 段 cron —— 新增共享 cronParse.parseCronExpr
 *   - bb062d4fd7 engine: chat.abort 级联 stopSubagentsForRequester + 新增 chat.abort.session
 *                （abortEmbeddedRunForSession BFS + validateChatAbortSessionParams schema）
 */

// ==========================================================================
// 模块一：共享 cron 解析 parseCronExpr（改动点 10 / TC-CRON）
// 忠实复刻自 apps/web/src/views/Task/components/cronParse.ts @ e62dbf740a
// ==========================================================================

/** 与 store / 编辑页共享的公共频率子集（不含编辑页特有的 weekdayInterval） */
export type ParsedFrequency = "daily" | "weekly" | "monthly" | "workingDay";

export interface ParsedCron {
  /** HH:mm */
  time: string;
  frequency: ParsedFrequency;
  /** weekly：星期数组（"0".."6"）；workingDay/其它为空 */
  weekdays: string[];
  /** weekly：原始星期字段（单选场景回填 weekday 用） */
  weekday: string;
  /** monthly：日期数组（"1".."31"） */
  monthDays: string[];
  /** monthly：原始首个日期（回填 monthDay 用） */
  monthDay: string;
}

/** `*` 与 `?` 均视为"未约束" */
function isUnset(field: string): boolean {
  return field === "*" || field === "?";
}

/** 展开星期字段：支持 "1-5" 区间与 "1,3,5" 列表 */
function expandWeekdays(dayOfWeek: string): string[] {
  if (dayOfWeek.includes("-")) {
    const [start, end] = dayOfWeek.split("-").map((d) => parseInt(d.trim(), 10));
    const out: string[] = [];
    for (let i = start; i <= end; i++) out.push(String(i));
    return out;
  }
  return dayOfWeek.includes(",")
    ? dayOfWeek.split(",").map((d) => d.trim())
    : [dayOfWeek.trim()];
}

/**
 * 解析 cron 表达式为结构化频率信息。
 * 无法识别（段数非 5/6）时返回 null，由调用方决定回退行为。
 * 同时支持 5 段（分 时 日 月 周）与 6 段（秒 分 时 日 月 周）。
 */
export function parseCronExpr(expr: string): ParsedCron | null {
  const parts = expr.trim().split(/\s+/);

  let minute: string;
  let hour: string;
  let dayOfMonth: string;
  let dayOfWeek: string;
  if (parts.length >= 6) {
    // 秒 分 时 日 月 周
    [, minute, hour, dayOfMonth, , dayOfWeek] = parts;
  } else if (parts.length === 5) {
    // 分 时 日 月 周
    [minute, hour, dayOfMonth, , dayOfWeek] = parts;
  } else {
    return null;
  }

  const time = `${hour.padStart(2, "0")}:${minute.padStart(2, "0")}`;
  const result: ParsedCron = {
    time,
    frequency: "daily",
    weekdays: [],
    weekday: "0",
    monthDays: [],
    monthDay: "1",
  };

  if (!isUnset(dayOfMonth)) {
    result.frequency = "monthly";
    result.monthDay = dayOfMonth;
    result.monthDays = dayOfMonth.includes(",")
      ? dayOfMonth.split(",").map((d) => d.trim())
      : [dayOfMonth.trim()];
  } else if (!isUnset(dayOfWeek)) {
    if (dayOfWeek === "1-5" || dayOfWeek === "1,2,3,4,5") {
      result.frequency = "workingDay";
    } else {
      result.frequency = "weekly";
      result.weekday = dayOfWeek;
      result.weekdays = expandWeekdays(dayOfWeek);
    }
  }
  // 日期与星期都未约束 → 保持 daily

  return result;
}

/**
 * 编辑页回填的回退契约：编辑页原 parseJobToFormData 只认 6 段，导致 5 段回落默认 09:00。
 * 修复后统一走 parseCronExpr；仅当返回 null（真正无法识别）才回退默认时间。
 * 用它锁定"5 段不再回落 09:00"的核心回归。
 */
export const CRON_FALLBACK_TIME = "09:00";
export function resolveEditFormTime(expr: string): string {
  const parsed = parseCronExpr(expr);
  return parsed ? parsed.time : CRON_FALLBACK_TIME;
}

// ==========================================================================
// 模块二：chat.abort.session 级联停子 agent（改动点 6 / TC-ABORT）
// 忠实复刻自 src/gateway/server-methods/chat.ts @ bb062d4fd7
//   - validateChatAbortSessionParams（schema: sessionKey 必填 NonEmpty, runId 可选, 无额外字段）
//   - abortEmbeddedRunForSession(childSessionKey)：stopOne(target) + BFS 后代，去重，异常吞掉
//   - chat.abort.session handler 的响应决策树
// ==========================================================================

// ---- schema 校验（对应 ChatAbortSessionParamsSchema，additionalProperties:false）----
export interface ChatAbortSessionParams {
  sessionKey: string;
  runId?: string;
}
export interface ValidateResult {
  ok: boolean;
  errors: string[];
}
const ALLOWED_ABORT_KEYS = new Set(["sessionKey", "runId"]);

/** 复刻 validateChatAbortSessionParams：sessionKey 为 NonEmptyString 必填，runId 可选，禁止额外字段。 */
export function validateChatAbortSessionParams(params: unknown): ValidateResult {
  const errors: string[] = [];
  if (typeof params !== "object" || params === null || Array.isArray(params)) {
    return { ok: false, errors: ["params must be an object"] };
  }
  const obj = params as Record<string, unknown>;
  for (const key of Object.keys(obj)) {
    if (!ALLOWED_ABORT_KEYS.has(key)) errors.push(`unexpected property: ${key}`);
  }
  if (typeof obj.sessionKey !== "string" || obj.sessionKey.length === 0) {
    errors.push("sessionKey must be a non-empty string");
  }
  if (obj.runId !== undefined && (typeof obj.runId !== "string" || obj.runId.length === 0)) {
    errors.push("runId must be a non-empty string when present");
  }
  return { ok: errors.length === 0, errors };
}

// ---- embedded run 停止行为模型 ----

/** subagent 注册表：requester(childSessionKey) → 其直接后代 run 列表。 */
export interface SubagentRun {
  childSessionKey: string;
}

export interface AbortWorld {
  /** sessionKey → sessionId（存在才表示有活跃 embedded run 可停） */
  store: Record<string, string | undefined>;
  /** requesterSessionKey → 直接后代 runs（用于 BFS）。 */
  registry: Record<string, SubagentRun[]>;
  /** 记录被 abortEmbeddedPiRun 停掉的 sessionId */
  abortedPiRuns: string[];
  /** 记录被 clearSessionQueues 清理的 key */
  clearedQueues: string[][];
  /** 记录被 markSubagentRunTerminated 的 childSessionKey */
  terminated: string[];
}

export function createAbortWorld(init: Partial<AbortWorld> = {}): AbortWorld {
  return {
    store: init.store ?? {},
    registry: init.registry ?? {},
    abortedPiRuns: [],
    clearedQueues: [],
    terminated: [],
  };
}

/**
 * 复刻 listDescendantRunsForRequester 的 BFS 语义：
 * 从 requester 出发，逐层展开 registry 中的后代，返回展开后的 run 列表（含子子孙）。
 * 真实实现是读注册表做整棵子树遍历；这里用 registry 做等价 BFS。
 */
export function listDescendantRunsForRequester(world: AbortWorld, requester: string): SubagentRun[] {
  const out: SubagentRun[] = [];
  const visited = new Set<string>([requester]);
  const queue: string[] = [requester];
  while (queue.length > 0) {
    const cur = queue.shift() as string;
    const children = world.registry[cur] ?? [];
    for (const child of children) {
      const key = child.childSessionKey;
      if (visited.has(key)) continue;
      visited.add(key);
      out.push(child);
      queue.push(key);
    }
  }
  return out;
}

/**
 * 复刻 abortEmbeddedRunForSession(childSessionKey)：
 *   stopOne(target) 先停目标会话本身 → 再 BFS 后代逐个 stopOne（去重）。
 *   stopOne：store 拿 sessionId → 有则 abortEmbeddedPiRun + anyAborted=true → clearQueues → markTerminated；
 *            解析/读取异常静默跳过，不阻断其他会话的停止。
 *   @returns anyAborted：至少成功停了一个 embedded run。
 */
export function abortEmbeddedRunForSession(world: AbortWorld, childSessionKey: string): boolean {
  let anyAborted = false;

  const stopOne = (sessionKey: string) => {
    try {
      // 模拟 parseAgentSessionKey：空/异常 key 抛错被 catch 吞掉
      if (!sessionKey || sessionKey.startsWith("__throw__")) {
        throw new Error("bad session key");
      }
      const sessionId = world.store[sessionKey];
      if (sessionId) {
        world.abortedPiRuns.push(sessionId);
        anyAborted = true;
      }
      world.clearedQueues.push([sessionKey, ...(sessionId ? [sessionId] : [])]);
      world.terminated.push(sessionKey);
    } catch {
      // sessionKey 格式异常或 store 读取失败时静默跳过，不阻断其他会话的停止
    }
  };

  // 先停目标会话本身
  stopOne(childSessionKey);

  // 再级联停止其所有后代（BFS，含子子Agent），按 childSessionKey 去重
  const descendants = listDescendantRunsForRequester(world, childSessionKey);
  const seenKeys = new Set<string>();
  for (const run of descendants) {
    const key = run.childSessionKey?.trim();
    if (!key || seenKeys.has(key)) continue;
    seenKeys.add(key);
    stopOne(key);
  }

  return anyAborted;
}

// ---- chat.abort.session handler 响应决策树 ----

export interface AbortResponse {
  ok: boolean;
  errorCode?: "INVALID_REQUEST";
  errorMsg?: string;
  result?: { ok: true; aborted: boolean; runIds: string[] };
}

export interface HandlerDeps {
  world: AbortWorld;
  /** abortChatRunsForSessionKey 的结果（无 runId 分支） */
  runsAbort?: { unauthorized?: boolean; aborted: boolean; runIds: string[] };
  /** runId → active controller（有则命中 chatAbortControllers） */
  activeControllers?: Record<string, { sessionKey: string; canAbort: boolean; canAbortWithoutMatch: boolean }>;
}

/**
 * 复刻 chat.abort.session handler 的关键分支（用于契约断言）：
 *  1. 参数非法 → INVALID_REQUEST
 *  2. 无 runId：先 abortChatRunsForSessionKey；unauthorized→error；否则 aborted = res.aborted || embeddedAborted
 *  3. 有 runId 但 controllers 找不到 → 尝试 embedded，aborted=embeddedAborted，runIds=[]
 *  4. 有 runId 命中但 sessionKey 不匹配且无越权权限 → error(runId does not match)
 *  5. 有 runId 命中但无 abort 权限 → unauthorized
 */
export function chatAbortSession(params: unknown, deps: HandlerDeps): AbortResponse {
  const v = validateChatAbortSessionParams(params);
  if (!v.ok) {
    return { ok: false, errorCode: "INVALID_REQUEST", errorMsg: `invalid chat.abort.session params: ${v.errors.join("; ")}` };
  }
  const { sessionKey, runId } = params as ChatAbortSessionParams;

  if (!runId) {
    const res = deps.runsAbort ?? { aborted: false, runIds: [] };
    if (res.unauthorized) {
      return { ok: false, errorCode: "INVALID_REQUEST", errorMsg: "unauthorized" };
    }
    const embeddedAborted = abortEmbeddedRunForSession(deps.world, sessionKey);
    return { ok: true, result: { ok: true, aborted: res.aborted || embeddedAborted, runIds: res.runIds } };
  }

  const active = deps.activeControllers?.[runId];
  if (!active) {
    const embeddedAborted = abortEmbeddedRunForSession(deps.world, sessionKey);
    return { ok: true, result: { ok: true, aborted: embeddedAborted, runIds: [] } };
  }
  if (active.sessionKey !== sessionKey && !active.canAbortWithoutMatch) {
    return { ok: false, errorCode: "INVALID_REQUEST", errorMsg: "runId does not match sessionKey" };
  }
  if (!active.canAbort) {
    return { ok: false, errorCode: "INVALID_REQUEST", errorMsg: "unauthorized" };
  }
  // 命中且有权限：停掉该 runId
  return { ok: true, result: { ok: true, aborted: true, runIds: [runId] } };
}
