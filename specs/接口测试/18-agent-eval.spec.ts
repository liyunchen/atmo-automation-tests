import { createServer } from "node:http";
import { afterAll, describe, expect, it } from "vitest";
import {
  agentEvalConfig,
  evaluateRules,
  loadAgentEvalCases,
  runAgentJudge,
  runAgentStream,
  writeAgentEvalReport,
  type AgentRunResult,
} from "../../fixtures/agent-eval.ts";

const enabled =
  process.env.NAVOS_TEST_LAYER === "L3" &&
  ["1", "true"].includes((process.env.NAVOS_TEST_AGENT_EVAL ?? "").toLowerCase());
const live = enabled ? it : it.skip;
const cases = await loadAgentEvalCases();
const repeats = Math.max(1, Number(process.env.NAVOS_AGENT_EVAL_REPEATS ?? 1));
const results: AgentRunResult[] = [];

describe("Agent 评测规则引擎", () => {
  it("同时执行包含词、禁用词、长度和延迟门禁", () => {
    const ruleResults = evaluateRules(
      {
        id: "rule-smoke",
        prompt: "test",
        rules: {
          minLength: 2,
          maxLength: 20,
          mustContain: ["正确"],
          mustNotContain: ["Error:"],
          maxFirstTokenMs: 1_000,
          maxTotalMs: 2_000,
        },
      },
      { answer: "正确答案", firstTokenMs: 100, totalMs: 500 },
    );
    expect(ruleResults.every((rule) => rule.passed)).toBe(true);
  });

  it("聚合 OpenAI SSE 内容并校验正常结束事件", async () => {
    const server = createServer((_request, response) => {
      response.writeHead(200, { "Content-Type": "text/event-stream" });
      response.write('data: {"choices":[{"delta":{"role":"assistant"},"finish_reason":null}]}\n\n');
      response.write('data: {"choices":[{"delta":{"content":"你"},"finish_reason":null}]}\n\n');
      response.write('data: {"choices":[{"delta":{"content":"好"},"finish_reason":null}]}\n\n');
      response.write('data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n');
      response.end("data: [DONE]\n\n");
    });
    await new Promise<void>((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("mock SSE server 未取得端口");
    const originalUrl = agentEvalConfig.gatewayUrl;
    const originalToken = agentEvalConfig.gatewayToken;
    agentEvalConfig.gatewayUrl = `http://127.0.0.1:${address.port}`;
    agentEvalConfig.gatewayToken = "";
    try {
      const reply = await runAgentStream({ id: "sse-smoke", prompt: "你好" }, 1);
      expect(reply.answer).toBe("你好");
      expect(reply.finishReason).toBe("stop");
      expect(reply.firstTokenMs).not.toBeNull();
    } finally {
      agentEvalConfig.gatewayUrl = originalUrl;
      agentEvalConfig.gatewayToken = originalToken;
      await new Promise<void>((resolveClose, rejectClose) =>
        server.close((error) => (error ? rejectClose(error) : resolveClose())),
      );
    }
  });
});

describe.sequential("Navos Agent 流式回复效果评测", () => {
  afterAll(async () => {
    if (results.length === 0) return;
    const paths = await writeAgentEvalReport(results);
    console.log(`[agent-eval] 完整回复与评分：${paths.markdownPath}`);
  });

  for (const evalCase of cases) {
    live(`${evalCase.id} [L3] 流式回复与质量门禁`, async () => {
      const failures: string[] = [];
      for (let repeat = 1; repeat <= repeats; repeat += 1) {
        let result: AgentRunResult;
        try {
          const streamed = await runAgentStream(evalCase, repeat);
          const rules = evaluateRules(evalCase, streamed);
          let judge: Awaited<ReturnType<typeof runAgentJudge>>;
          let judgeError: string | undefined;
          try {
            judge = await runAgentJudge(evalCase, streamed.answer);
          } catch (error) {
            judgeError = `Judge 失败：${error instanceof Error ? `${error.name}: ${error.message}` : String(error)}`;
          }
          const judgePassed = judge
            ? judge.passed && judge.score >= (evalCase.judge?.minScore ?? agentEvalConfig.judgeMinScore)
            : !agentEvalConfig.judgeEnabled;
          result = {
            ...streamed,
            rules,
            judge,
            error: judgeError,
            passed: rules.every((rule) => rule.passed) && judgePassed && !judgeError,
          };
        } catch (error) {
          result = {
            caseId: evalCase.id,
            repeat,
            sessionKey: "request-failed",
            prompt: evalCase.prompt,
            answer: "",
            firstTokenMs: null,
            totalMs: 0,
            finishReason: null,
            rules: [],
            error: error instanceof Error ? `${error.name}: ${error.message}` : String(error),
            passed: false,
          };
        }
        results.push(result);
        if (!result.passed) failures.push(formatFailure(result));
      }
      expect(failures, failures.join("\n\n")).toEqual([]);
    }, agentEvalConfig.timeoutMs + 10_000);
  }
});

function formatFailure(result: AgentRunResult): string {
  const failedRules = result.rules.filter((rule) => !rule.passed).map((rule) => rule.detail);
  return `[${result.caseId}#${result.repeat}] ${result.error ?? (failedRules.join("；") || result.judge?.reason || "评测失败")}`;
}
