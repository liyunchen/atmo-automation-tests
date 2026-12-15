import { describe, expect, it } from "vitest";
import { caseTitle, conditionalIt } from "../../fixtures/helpers.ts";
import {
  parseCronExpr,
  resolveEditFormTime,
  CRON_FALLBACK_TIME,
  validateChatAbortSessionParams,
  abortEmbeddedRunForSession,
  listDescendantRunsForRequester,
  chatAbortSession,
  createAbortWorld,
} from "../../fixtures/daily-change-2026-07-20.ts";

/**
 * 2026-07-20 变更测试 —— 可自动化用例（契约层，严格模式）
 *
 * 运行：npm run test:daily-0720
 * 覆盖两组纯逻辑改动：
 *   - TC-CRON：编辑页 5 段 cron 回填（cronParse.parseCronExpr，源 e62dbf740a）
 *   - TC-ABORT：chat.abort.session 级联停子 agent + 参数校验（源 bb062d4fd7）
 *
 * 说明：这是「仓外契约模型」，忠实复刻当日 git diff 的逻辑，可信度低于仓内真单测
 * （仓内 vitest4 需 Node ≥20.12，本机 Node18 跑不了，见真测报告）。全绿=契约锁定通过。
 * 依赖 Electron/live 后端/多环境的用例用 conditionalIt(...) 跳过并标注原因。
 */

describe("变更测试 2026-07-20 / 模块九 定时任务编辑页 5 段 cron 回填 (TC-CRON)", () => {
  conditionalIt(null)(caseTitle("TC-CRON-301", "P0", "编辑 5 段 cron 任务正确回填执行时间，不回落 09:00"), () => {
    // 会话/AI 创建的 5 段表达式：分 时 日 月 周 —— 12:30 每天
    const parsed = parseCronExpr("30 12 * * *");
    expect(parsed).not.toBeNull();
    expect(parsed?.time).toBe("12:30");
    expect(parsed?.frequency).toBe("daily");
    // 核心回归：5 段不再回落默认 09:00
    expect(resolveEditFormTime("30 12 * * *")).toBe("12:30");
    expect(resolveEditFormTime("30 12 * * *")).not.toBe(CRON_FALLBACK_TIME);
  });

  conditionalIt(null)(caseTitle("TC-CRON-302", "P1", "6 段 cron 仍兼容解析(秒 分 时 日 月 周)"), () => {
    // 0 秒 30 分 12 时 每天
    const parsed = parseCronExpr("0 30 12 * * *");
    expect(parsed?.time).toBe("12:30");
    expect(parsed?.frequency).toBe("daily");
    expect(resolveEditFormTime("0 30 12 * * *")).toBe("12:30");
  });

  conditionalIt(null)(caseTitle("TC-CRON-303", "P1", "1-5 识别为工作日(如 15 12 * * 1-5)"), () => {
    const parsed = parseCronExpr("15 12 * * 1-5");
    expect(parsed?.time).toBe("12:15");
    expect(parsed?.frequency).toBe("workingDay");
    // 列表形式 1,2,3,4,5 同样识别为工作日
    expect(parseCronExpr("15 12 * * 1,2,3,4,5")?.frequency).toBe("workingDay");
  });

  conditionalIt(null)(caseTitle("TC-CRON-305a", "P1", "weekly：单个星期与区间展开"), () => {
    const single = parseCronExpr("0 9 * * 3");
    expect(single?.frequency).toBe("weekly");
    expect(single?.weekday).toBe("3");
    expect(single?.weekdays).toEqual(["3"]);
    // 非 1-5 的区间按 weekly 展开（如周六到周日 6-0 不适用，取 2-4）
    const range = parseCronExpr("0 9 * * 2-4");
    expect(range?.frequency).toBe("weekly");
    expect(range?.weekdays).toEqual(["2", "3", "4"]);
    // 逗号列表
    const list = parseCronExpr("0 9 * * 1,3,5");
    expect(list?.weekdays).toEqual(["1", "3", "5"]);
  });

  conditionalIt(null)(caseTitle("TC-CRON-305b", "P1", "monthly：指定日期回填 monthDay/monthDays"), () => {
    const m = parseCronExpr("0 8 15 * *");
    expect(m?.frequency).toBe("monthly");
    expect(m?.monthDay).toBe("15");
    expect(m?.monthDays).toEqual(["15"]);
    const multi = parseCronExpr("0 8 1,15 * *");
    expect(multi?.frequency).toBe("monthly");
    expect(multi?.monthDays).toEqual(["1", "15"]);
  });

  conditionalIt(null)(caseTitle("TC-CRON-305c", "P2", "? 与 * 均视为未约束(daily)"), () => {
    expect(parseCronExpr("0 9 ? * ?")?.frequency).toBe("daily");
    expect(parseCronExpr("0 9 * * *")?.frequency).toBe("daily");
  });

  conditionalIt(null)(caseTitle("TC-CRON-305d", "P1", "时分补零成 HH:mm"), () => {
    expect(parseCronExpr("5 9 * * *")?.time).toBe("09:05");
    expect(parseCronExpr("0 0 * * *")?.time).toBe("00:00");
  });

  conditionalIt(null)(caseTitle("TC-CRON-305e", "P1", "段数非 5/6 返回 null，调用方回退默认时间"), () => {
    expect(parseCronExpr("* * *")).toBeNull();
    expect(parseCronExpr("")).toBeNull();
    // 无法识别时回退默认 09:00（这是设计内的回退，仅对真正非法表达式生效）
    expect(resolveEditFormTime("* * *")).toBe(CRON_FALLBACK_TIME);
  });

  // SKIP-REASON: 需真实 web app 两处 UI 对比
  it.todo(caseTitle("TC-CRON-304", "P1", "列表与编辑页时间显示一致(UI)"));
});

describe("变更测试 2026-07-20 / 模块六 chat.abort.session 级联停子 agent (TC-ABORT)", () => {
  conditionalIt(null)(caseTitle("TC-ABORT-202", "P0", "chat.abort.session 停指定子会话并返回 aborted=true"), () => {
    const world = createAbortWorld({
      store: { "agent:child-1": "sid-child-1" },
      registry: {},
    });
    const anyAborted = abortEmbeddedRunForSession(world, "agent:child-1");
    expect(anyAborted).toBe(true);
    expect(world.abortedPiRuns).toEqual(["sid-child-1"]);
    expect(world.terminated).toContain("agent:child-1");
    // clearSessionQueues 带上 sessionKey + sessionId
    expect(world.clearedQueues[0]).toEqual(["agent:child-1", "sid-child-1"]);
  });

  conditionalIt(null)(caseTitle("TC-ABORT-203", "P1", "多层子子 agent 全部级联停止(BFS)"), () => {
    // 父 → 子 → 孙 三层
    const world = createAbortWorld({
      store: {
        "agent:parent": "sid-parent",
        "agent:child": "sid-child",
        "agent:grandchild": "sid-grand",
      },
      registry: {
        "agent:parent": [{ childSessionKey: "agent:child" }],
        "agent:child": [{ childSessionKey: "agent:grandchild" }],
      },
    });
    const descendants = listDescendantRunsForRequester(world, "agent:parent").map((r) => r.childSessionKey);
    expect(descendants).toEqual(["agent:child", "agent:grandchild"]);

    const anyAborted = abortEmbeddedRunForSession(world, "agent:parent");
    expect(anyAborted).toBe(true);
    // 整棵子树都被停：parent + child + grandchild
    expect(world.abortedPiRuns.sort()).toEqual(["sid-child", "sid-grand", "sid-parent"]);
    expect(world.terminated.sort()).toEqual(["agent:child", "agent:grandchild", "agent:parent"]);
  });

  conditionalIt(null)(caseTitle("TC-ABORT-203b", "P1", "后代 childSessionKey 去重，不重复停止"), () => {
    const world = createAbortWorld({
      store: { "agent:p": "sid-p", "agent:c": "sid-c" },
      // c 在多条路径下重复出现
      registry: {
        "agent:p": [{ childSessionKey: "agent:c" }, { childSessionKey: "agent:c" }],
      },
    });
    abortEmbeddedRunForSession(world, "agent:p");
    // c 只被停一次
    expect(world.terminated.filter((k) => k === "agent:c")).toHaveLength(1);
  });

  conditionalIt(null)(caseTitle("TC-ABORT-206", "P2", "session 解析/读取失败不阻断其他会话停止"), () => {
    const world = createAbortWorld({
      store: { "agent:ok": "sid-ok" },
      // 目标本身格式异常(会抛错被吞)，但后代正常
      registry: {
        "__throw__bad": [{ childSessionKey: "agent:ok" }],
      },
    });
    const anyAborted = abortEmbeddedRunForSession(world, "__throw__bad");
    // 异常目标被静默跳过，后代 agent:ok 仍被停
    expect(anyAborted).toBe(true);
    expect(world.terminated).toContain("agent:ok");
    expect(world.terminated).not.toContain("__throw__bad");
  });

  conditionalIt(null)(caseTitle("TC-ABORT-202b", "P1", "目标无活跃 embedded run 时 anyAborted=false 但不报错"), () => {
    const world = createAbortWorld({ store: {}, registry: {} });
    const anyAborted = abortEmbeddedRunForSession(world, "agent:no-run");
    expect(anyAborted).toBe(false);
    // 仍会尝试清队列 + 标记终止（幂等安全）
    expect(world.terminated).toContain("agent:no-run");
    expect(world.abortedPiRuns).toEqual([]);
  });

  conditionalIt(null)(caseTitle("TC-ABORT-204", "P1", "chat.abort.session 参数校验(schema)"), () => {
    // 合法：sessionKey 必填，runId 可选
    expect(validateChatAbortSessionParams({ sessionKey: "agent:a" }).ok).toBe(true);
    expect(validateChatAbortSessionParams({ sessionKey: "agent:a", runId: "r1" }).ok).toBe(true);
    // 非法：缺 sessionKey / 空串 / 额外字段 / runId 空串
    expect(validateChatAbortSessionParams({}).ok).toBe(false);
    expect(validateChatAbortSessionParams({ sessionKey: "" }).ok).toBe(false);
    expect(validateChatAbortSessionParams({ sessionKey: "a", extra: 1 }).ok).toBe(false);
    expect(validateChatAbortSessionParams({ sessionKey: "a", runId: "" }).ok).toBe(false);
    expect(validateChatAbortSessionParams(null).ok).toBe(false);
  });

  conditionalIt(null)(caseTitle("TC-ABORT-204b", "P1", "非法参数 handler 返回 INVALID_REQUEST"), () => {
    const world = createAbortWorld();
    const res = chatAbortSession({}, { world });
    expect(res.ok).toBe(false);
    expect(res.errorCode).toBe("INVALID_REQUEST");
  });

  conditionalIt(null)(caseTitle("TC-ABORT-201", "P0", "无 runId：aborted = runsAbort.aborted || embeddedAborted"), () => {
    const world = createAbortWorld({ store: { "agent:s": "sid-s" }, registry: {} });
    // runsAbort 未停任何 run，但 embedded 停了 → 整体 aborted=true
    const res = chatAbortSession({ sessionKey: "agent:s" }, { world, runsAbort: { aborted: false, runIds: [] } });
    expect(res.ok).toBe(true);
    expect(res.result?.aborted).toBe(true);
  });

  conditionalIt(null)(caseTitle("TC-ABORT-205", "P0", "无 runId 且 runsAbort 未授权 → unauthorized"), () => {
    const world = createAbortWorld();
    const res = chatAbortSession(
      { sessionKey: "agent:s" },
      { world, runsAbort: { unauthorized: true, aborted: false, runIds: [] } },
    );
    expect(res.ok).toBe(false);
    expect(res.errorMsg).toBe("unauthorized");
  });

  conditionalIt(null)(caseTitle("TC-ABORT-205b", "P1", "有 runId 命中但无权限 → unauthorized"), () => {
    const world = createAbortWorld();
    const res = chatAbortSession(
      { sessionKey: "agent:s", runId: "r1" },
      { world, activeControllers: { r1: { sessionKey: "agent:s", canAbort: false, canAbortWithoutMatch: false } } },
    );
    expect(res.ok).toBe(false);
    expect(res.errorMsg).toBe("unauthorized");
  });

  conditionalIt(null)(caseTitle("TC-ABORT-205c", "P1", "有 runId 但 sessionKey 不匹配且无越权权限 → runId does not match"), () => {
    const world = createAbortWorld();
    const res = chatAbortSession(
      { sessionKey: "agent:s", runId: "r1" },
      { world, activeControllers: { r1: { sessionKey: "agent:other", canAbort: true, canAbortWithoutMatch: false } } },
    );
    expect(res.ok).toBe(false);
    expect(res.errorMsg).toBe("runId does not match sessionKey");
  });

  conditionalIt(null)(caseTitle("TC-ABORT-201b", "P1", "有 runId 但 controllers 找不到 → 回退 embedded，runIds=[]"), () => {
    const world = createAbortWorld({ store: { "agent:s": "sid-s" }, registry: {} });
    const res = chatAbortSession({ sessionKey: "agent:s", runId: "ghost" }, { world, activeControllers: {} });
    expect(res.ok).toBe(true);
    expect(res.result?.aborted).toBe(true);
    expect(res.result?.runIds).toEqual([]);
  });
});
