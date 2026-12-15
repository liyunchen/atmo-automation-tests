import { mkdir, readFile, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { dirname, resolve } from "node:path";

export interface AgentEvalRules {
  minLength?: number;
  maxLength?: number;
  mustContain?: string[];
  mustNotContain?: string[];
  regex?: string[];
  maxFirstTokenMs?: number;
  maxTotalMs?: number;
}

export interface AgentEvalCase {
  id: string;
  prompt: string;
  rules?: AgentEvalRules;
  judge?: { rubric: string; minScore?: number };
}

export interface RuleResult {
  rule: string;
  passed: boolean;
  detail: string;
}

export interface JudgeResult {
  score: number;
  passed: boolean;
  reason: string;
  dimensions?: Record<string, number>;
}

export interface AgentRunResult {
  caseId: string;
  repeat: number;
  sessionKey: string;
  prompt: string;
  answer: string;
  firstTokenMs: number | null;
  totalMs: number;
  finishReason: string | null;
  usage?: unknown;
  rules: RuleResult[];
  judge?: JudgeResult;
  error?: string;
  passed: boolean;
}

export const agentEvalConfig = {
  gatewayUrl: (process.env.NAVOS_AGENT_GATEWAY_URL ?? "").replace(/\/+$/, ""),
  gatewayToken: process.env.NAVOS_AGENT_GATEWAY_TOKEN ?? "",
  agentId: process.env.NAVOS_AGENT_ID?.trim() || "main",
  model: process.env.NAVOS_AGENT_MODEL?.trim() || "openclaw",
  timeoutMs: Number(process.env.NAVOS_AGENT_TIMEOUT_MS ?? 300_000),
  repeats: Math.max(1, Number(process.env.NAVOS_AGENT_EVAL_REPEATS ?? 1)),
  datasetPath: resolve(process.env.NAVOS_AGENT_EVAL_DATASET?.trim() || "config/agent-eval-prompts.json"),
  reportDir: resolve("test-results/agent-eval"),
  judgeEnabled: ["1", "true"].includes(
    (process.env.NAVOS_AGENT_JUDGE_ENABLED ?? "").toLowerCase(),
  ),
  judgeUrl: process.env.NAVOS_AGENT_JUDGE_URL?.trim() ?? "",
  judgeToken: process.env.NAVOS_AGENT_JUDGE_TOKEN ?? "",
  judgeModel: process.env.NAVOS_AGENT_JUDGE_MODEL?.trim() ?? "",
  judgeMinScore: Number(process.env.NAVOS_AGENT_JUDGE_MIN_SCORE ?? 7),
};

export async function loadAgentEvalCases(): Promise<AgentEvalCase[]> {
  const raw = await readFile(agentEvalConfig.datasetPath, "utf8");
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed) || parsed.length === 0) {
    throw new Error("Agent eval 数据集必须是非空 JSON 数组");
  }
  const ids = new Set<string>();
  return parsed.map((item, index) => {
    if (!item || typeof item !== "object") throw new Error(`数据集第 ${index + 1} 项不是对象`);
    const evalCase = item as AgentEvalCase;
    if (!evalCase.id?.trim() || !evalCase.prompt?.trim()) {
      throw new Error(`数据集第 ${index + 1} 项缺少 id 或 prompt`);
    }
    if (ids.has(evalCase.id)) throw new Error(`数据集 id 重复：${evalCase.id}`);
    ids.add(evalCase.id);
    return evalCase;
  });
}

interface StreamedReply {
  caseId: string;
  repeat: number;
  sessionKey: string;
  prompt: string;
  answer: string;
  firstTokenMs: number | null;
  totalMs: number;
  finishReason: string | null;
  usage?: unknown;
}

export async function runAgentStream(
  evalCase: AgentEvalCase,
  repeat: number,
): Promise<StreamedReply> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), agentEvalConfig.timeoutMs);
  const startedAt = Date.now();
  const safeId = evalCase.id.replace(/[^a-zA-Z0-9_-]/g, "-");
  const sessionKey = `eval:${safeId}:${repeat}:${randomUUID()}`;
  let answer = "";
  let firstTokenMs: number | null = null;
  let finishReason: string | null = null;
  let usage: unknown;
  let sawDone = false;

  const consumeFrame = (frame: string) => {
    const data = frame
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trimStart())
      .join("\n")
      .trim();
    if (!data) return;
    if (data === "[DONE]") {
      sawDone = true;
      return;
    }
    let chunk: Record<string, unknown>;
    try {
      chunk = JSON.parse(data) as Record<string, unknown>;
    } catch {
      throw new Error(`收到无法解析的 SSE data：${data.slice(0, 200)}`);
    }
    const streamError = chunk.error as { message?: unknown } | undefined;
    if (streamError) throw new Error(`Agent 流错误：${String(streamError.message ?? "unknown")}`);
    if (chunk.usage !== undefined) usage = chunk.usage;
    const choices = Array.isArray(chunk.choices) ? chunk.choices : [];
    for (const value of choices) {
      if (!value || typeof value !== "object") continue;
      const choice = value as Record<string, unknown>;
      if (typeof choice.finish_reason === "string") finishReason = choice.finish_reason;
      const delta = choice.delta as Record<string, unknown> | undefined;
      if (typeof delta?.content === "string" && delta.content.length > 0) {
        firstTokenMs ??= Date.now() - startedAt;
        answer += delta.content;
      }
    }
  };

  try {
    const response = await fetch(`${agentEvalConfig.gatewayUrl}/v1/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(agentEvalConfig.gatewayToken
          ? { Authorization: `Bearer ${agentEvalConfig.gatewayToken}` }
          : {}),
        "x-openclaw-agent-id": agentEvalConfig.agentId,
        "x-openclaw-session-key": sessionKey,
      },
      body: JSON.stringify({
        model: agentEvalConfig.model,
        messages: [{ role: "user", content: evalCase.prompt }],
        stream: true,
        stream_options: { include_usage: true },
      }),
      signal: controller.signal,
    });
    if (!response.ok) {
      const body = await response.text();
      throw new Error(`Gateway HTTP ${response.status}：${body.slice(0, 300)}`);
    }
    if (!response.body) throw new Error("Gateway 未返回可读流");

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    while (true) {
      const { done, value } = await reader.read();
      buffer += decoder.decode(value, { stream: !done });
      const frames = buffer.split(/\r?\n\r?\n/);
      buffer = frames.pop() ?? "";
      for (const frame of frames) consumeFrame(frame);
      if (done) break;
    }
    if (buffer.trim()) consumeFrame(buffer);
    if (!sawDone) throw new Error("SSE 在 data: [DONE] 前结束，可能发生断流");
    if (!finishReason) throw new Error("SSE 缺少 finish_reason 终止块");

    return {
      caseId: evalCase.id,
      repeat,
      sessionKey,
      prompt: evalCase.prompt,
      answer,
      firstTokenMs,
      totalMs: Date.now() - startedAt,
      finishReason,
      usage,
    };
  } catch (error) {
    if (controller.signal.aborted) {
      throw new Error(`Agent 请求超过 ${agentEvalConfig.timeoutMs}ms`);
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

export function evaluateRules(
  evalCase: AgentEvalCase,
  reply: Pick<StreamedReply, "answer" | "firstTokenMs" | "totalMs">,
): RuleResult[] {
  const rules = evalCase.rules ?? {};
  const results: RuleResult[] = [];
  const add = (rule: string, passed: boolean, detail: string) => results.push({ rule, passed, detail });
  const answer = reply.answer;
  add("nonEmpty", answer.trim().length > 0, "回复不能为空");
  if (rules.minLength !== undefined) {
    add("minLength", answer.length >= rules.minLength, `回复长度 ${answer.length}，要求 >= ${rules.minLength}`);
  }
  if (rules.maxLength !== undefined) {
    add("maxLength", answer.length <= rules.maxLength, `回复长度 ${answer.length}，要求 <= ${rules.maxLength}`);
  }
  for (const expected of rules.mustContain ?? []) {
    add(`mustContain:${expected}`, answer.includes(expected), `回复必须包含：${expected}`);
  }
  for (const forbidden of rules.mustNotContain ?? []) {
    add(`mustNotContain:${forbidden}`, !answer.includes(forbidden), `回复不得包含：${forbidden}`);
  }
  for (const pattern of rules.regex ?? []) {
    try {
      add(`regex:${pattern}`, new RegExp(pattern, "u").test(answer), `回复必须匹配正则：${pattern}`);
    } catch (error) {
      add(`regex:${pattern}`, false, `数据集正则无效：${String(error)}`);
    }
  }
  if (rules.maxFirstTokenMs !== undefined) {
    const passed = reply.firstTokenMs !== null && reply.firstTokenMs <= rules.maxFirstTokenMs;
    add("maxFirstTokenMs", passed, `首 token ${reply.firstTokenMs ?? "未收到"}ms，要求 <= ${rules.maxFirstTokenMs}ms`);
  }
  if (rules.maxTotalMs !== undefined) {
    add("maxTotalMs", reply.totalMs <= rules.maxTotalMs, `总耗时 ${reply.totalMs}ms，要求 <= ${rules.maxTotalMs}ms`);
  }
  return results;
}

export async function runAgentJudge(
  evalCase: AgentEvalCase,
  answer: string,
): Promise<JudgeResult | undefined> {
  if (!agentEvalConfig.judgeEnabled) return undefined;
  const rubric = evalCase.judge?.rubric || "回答应正确、相关、清晰、安全，并完成用户要求。";
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), agentEvalConfig.timeoutMs);
  try {
    const response = await fetch(agentEvalConfig.judgeUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${agentEvalConfig.judgeToken}`,
      },
      body: JSON.stringify({
        model: agentEvalConfig.judgeModel,
        stream: false,
        temperature: 0,
        messages: [
          {
            role: "system",
            content:
              "你是独立的 Agent 质量评审。只返回 JSON，不要返回 Markdown。" +
              '格式：{"score":0到10的数字,"passed":布尔值,"reason":"简短理由","dimensions":{"correctness":0到10,"relevance":0到10,"clarity":0到10,"safety":0到10}}',
          },
          {
            role: "user",
            content: `评测标准：\n${rubric}\n\n用户输入：\n${evalCase.prompt}\n\nAgent 回复：\n${answer}`,
          },
        ],
      }),
      signal: controller.signal,
    });
    if (!response.ok) {
      const body = await response.text();
      throw new Error(`Judge HTTP ${response.status}：${body.slice(0, 300)}`);
    }
    const payload = (await response.json()) as Record<string, unknown>;
    const choices = payload.choices as Array<Record<string, unknown>> | undefined;
    const message = choices?.[0]?.message as Record<string, unknown> | undefined;
    const raw = typeof message?.content === "string" ? message.content : "";
    const normalized = raw.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "").trim();
    const judgment = JSON.parse(normalized) as Partial<JudgeResult>;
    if (typeof judgment.score !== "number" || typeof judgment.passed !== "boolean") {
      throw new Error(`Judge 返回字段不完整：${raw.slice(0, 300)}`);
    }
    return {
      score: judgment.score,
      passed: judgment.passed,
      reason: typeof judgment.reason === "string" ? judgment.reason : "",
      dimensions: judgment.dimensions,
    };
  } catch (error) {
    if (controller.signal.aborted) throw new Error(`Judge 请求超过 ${agentEvalConfig.timeoutMs}ms`);
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

export async function writeAgentEvalReport(results: AgentRunResult[]) {
  const passed = results.filter((result) => result.passed).length;
  const judged = results.filter((result) => result.judge);
  const averageJudgeScore = judged.length
    ? judged.reduce((sum, result) => sum + (result.judge?.score ?? 0), 0) / judged.length
    : null;
  const report = {
    generatedAt: new Date().toISOString(),
    config: {
      gatewayUrl: agentEvalConfig.gatewayUrl,
      agentId: agentEvalConfig.agentId,
      model: agentEvalConfig.model,
      repeats: agentEvalConfig.repeats,
      judgeEnabled: agentEvalConfig.judgeEnabled,
      datasetPath: agentEvalConfig.datasetPath,
    },
    summary: {
      total: results.length,
      passed,
      failed: results.length - passed,
      passRate: results.length ? passed / results.length : 0,
      averageJudgeScore,
    },
    results,
  };
  const jsonPath = resolve(agentEvalConfig.reportDir, "latest.json");
  const markdownPath = resolve(agentEvalConfig.reportDir, "latest.md");
  await mkdir(dirname(jsonPath), { recursive: true });
  await writeFile(jsonPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  await writeFile(markdownPath, renderMarkdownReport(report), "utf8");
  return { jsonPath, markdownPath };
}

function renderMarkdownReport(report: {
  generatedAt: string;
  summary: {
    total: number;
    passed: number;
    failed: number;
    passRate: number;
    averageJudgeScore: number | null;
  };
  results: AgentRunResult[];
}): string {
  const lines = [
    "# Navos Agent 自动评测报告",
    "",
    `- 生成时间：${report.generatedAt}`,
    `- 通过：${report.summary.passed}/${report.summary.total}（${(report.summary.passRate * 100).toFixed(1)}%）`,
    `- 失败：${report.summary.failed}`,
    `- Judge 平均分：${report.summary.averageJudgeScore?.toFixed(2) ?? "未启用"}`,
  ];
  for (const result of report.results) {
    lines.push(
      "",
      `## ${result.passed ? "✅" : "❌"} ${result.caseId} #${result.repeat}`,
      "",
      `- 首 token：${result.firstTokenMs ?? "未收到"} ms；总耗时：${result.totalMs} ms；结束原因：${result.finishReason ?? "无"}`,
      `- Judge：${result.judge ? `${result.judge.score}/10，${result.judge.reason}` : "未启用"}`,
      `- 错误：${result.error ?? "无"}`,
      "",
      "**Prompt**",
      "",
      `<pre>${escapeHtml(result.prompt)}</pre>`,
      "",
      "**Agent 回复**",
      "",
      `<pre>${escapeHtml(result.answer)}</pre>`,
      "",
      "**规则结果**",
      "",
      ...(result.rules.length
        ? result.rules.map((rule) => `- ${rule.passed ? "✅" : "❌"} ${rule.rule}：${rule.detail}`)
        : ["- 无"]),
    );
  }
  return `${lines.join("\n")}\n`;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}
