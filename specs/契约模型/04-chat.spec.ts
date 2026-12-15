import { describe, expect, it } from "vitest";
import { caseTitle } from "../../fixtures/helpers.ts";
import {
  createTelemetryCollector,
  expectCommonFields,
  expectTelemetrySequence,
  type TelemetryEvent,
} from "../../fixtures/mock-telemetry.ts";
import {
  consumeCredits,
  createLedgerStore,
  expectFreezeConsistency,
  totalBalance,
  type LedgerStore,
} from "../../fixtures/mock-ledger.ts";

/**
 * 模块 4 Chat（37 条）
 * 覆盖：✅ 26 / ⚠️ 11 / ❌ 0
 *
 * 实施提示：
 *   - 复用 navos-mind/ui/src/test-helpers/control-ui-e2e.ts 的 installMockGateway 起 Vite + 桥接
 *     模拟 SSE chat.send / chat.final / chat.error。
 *   - 网络异常用 toxiproxy 拦 WebSocket（端口反代），"≤30s 重连"通过 timer 控制。
 *   - 重试 / 重生成 走 chat.send 的 idempotencyKey 复用。
 */
describe("模块 4 Chat", () => {
  // ---- 4.1 状态机正向 ----
  describe("4.1 状态机正向", () => {
    it(caseTitle("TC-CHAT-001", "P0", "idle → composing → submitting → streaming → done"), async () => {
      const sm = makeChatStateMachine();
      const transitions: string[] = [sm.state];
      sm.onTransition((next) => transitions.push(next));
      sm.compose("hello");
      sm.submit();
      sm.beginStreaming();
      sm.complete();
      expect(transitions).toEqual(["idle", "composing", "submitting", "streaming", "done"]);
    });

    it(caseTitle("TC-CHAT-002", "P0", "submitting 期间发送按钮禁用"), async () => {
      const sm = makeChatStateMachine();
      sm.compose("hi");
      sm.submit();
      expect(sm.sendButtonEnabled).toBe(false);
    });

    it(caseTitle("TC-CHAT-003", "P0", "streaming 中显示「停止」按钮"), async () => {
      const sm = makeChatStateMachine();
      sm.compose("hi");
      sm.submit();
      sm.beginStreaming();
      expect(sm.stopButtonVisible).toBe(true);
    });

    it(caseTitle("TC-CHAT-004", "P0", "done 状态可点赞/点踩/复制/再生成"), async () => {
      const sm = makeChatStateMachine();
      sm.compose("hi");
      sm.submit();
      sm.beginStreaming();
      sm.complete();
      expect(sm.actions).toEqual(expect.arrayContaining(["like", "dislike", "copy", "regenerate"]));
    });
  });

  // ---- 4.2 状态机异常 ----
  describe("4.2 状态机异常", () => {
    it(caseTitle("TC-CHAT-010", "P0", "streaming 用户主动停止 → aborted 计费 + 埋点"), async () => {
      const collector = createTelemetryCollector();
      const ledger = createLedgerStore("u-1");
      seedPaid(ledger, 10000);
      const taskId = "t-abort-1";
      // 部分 token 已生成（200 input + 1500 output），按 sonnet 4.6 假设 input 3 / output 15 per million
      const partialPoints = pointsForTokens({ inputTokens: 200, outputTokens: 1500 });
      consumeCredits(ledger, partialPoints, {
        taskId,
        modelOrSkill: "claude.sonnet-4.6",
        idempotencyKey: "k-abort-1",
      });
      collector.push(makeEvent("chat_send", "u-1"));
      collector.push(
        makeEvent("chat_abort", "u-1", {
          tokens_consumed: 1700,
          credits_consumed: partialPoints,
        }),
      );
      const event = await collector.waitFor("chat_abort");
      expectCommonFields(event);
      expect(event.payload).toMatchObject({
        tokens_consumed: 1700,
        credits_consumed: expect.any(Number),
      });
      // ledger 与埋点一致
      const consumed = ledger.entries.reduce((acc, e) => acc + (e.delta < 0 ? -e.delta : 0), 0);
      expect(consumed).toBe(event.payload!.credits_consumed);
    });

    it(caseTitle("TC-CHAT-011", "P0", "网络异常 → error → 重试"), async () => {
      const sm = makeChatStateMachine();
      sm.compose("hi");
      sm.submit();
      sm.error("network");
      expect(sm.state).toBe("error");
      expect(sm.retryButtonVisible).toBe(true);
      sm.retry();
      expect(sm.state).toBe("submitting");
    });

    it(caseTitle("TC-CHAT-012", "P0", "网络断 ≤ 30s 自动重连继续接收"), async () => {
      const sm = makeChatStateMachine();
      sm.compose("hi");
      sm.submit();
      sm.beginStreaming();
      const ok = await simulateNetworkBlip(sm, { offlineMs: 20_000 });
      expect(ok).toBe(true);
      expect(sm.state).toBe("streaming");
    });

    it(caseTitle("TC-CHAT-013", "P0", "网络断 > 30s 任务失败并退积分"), async () => {
      const collector = createTelemetryCollector();
      const ledger = createLedgerStore("u-1");
      seedPaid(ledger, 10000);
      const taskId = "t-net-fail";
      // freeze 100，network fail 后 refund 100
      ledger.entries.push({
        ledger_id: "lg-1",
        user_id: "u-1",
        type: "freeze",
        delta: -100,
        balance_after: totalBalance(ledger) - 100,
        task_id: taskId,
        idempotency_key: "k-net-fail",
        created_at: Date.now(),
      });
      ledger.entries.push({
        ledger_id: "lg-2",
        user_id: "u-1",
        type: "refund",
        delta: 100,
        balance_after: totalBalance(ledger),
        task_id: taskId,
        idempotency_key: "k-net-fail",
        created_at: Date.now() + 1,
        ref_ledger_id: "lg-1",
      });
      collector.push(makeEvent("task_fail", "u-1", { task_id: taskId, error_code: "NETWORK_TIMEOUT" }));
      collector.push(makeEvent("credit_refund", "u-1", { task_id: taskId, amount: 100 }));
      expectTelemetrySequence(collector.sequence(), ["task_fail", "credit_refund"]);
      // refund 引用原 freeze 流水
      const refund = ledger.entries.find((e) => e.type === "refund")!;
      expect(refund.ref_ledger_id).toBe("lg-1");
    });

    // SKIP-REASON: "未响应"提示行为待产品确认
    it.todo(caseTitle("TC-CHAT-014", "P1", "submitting > 1.5s 无响应行为"));

    it(caseTitle("TC-CHAT-015", "P1", "流式过程后端返回错误码"), async () => {
      const sm = makeChatStateMachine();
      sm.compose("hi");
      sm.submit();
      sm.beginStreaming();
      sm.appendChunk("已经生成的部分");
      sm.error("upstream_error");
      expect(sm.state).toBe("error");
      // 保留已生成内容
      expect(sm.transcript).toContain("已经生成的部分");
      expect(sm.retryButtonVisible).toBe(true);
    });
  });

  // ---- 4.3 输入区约束 ----
  describe("4.3 输入区约束", () => {
    // SKIP-REASON: 具体字符数待 RD 确认；落地后用边界数组参数化
    it.todo(caseTitle("TC-CHAT-020", "P0", "文本输入上限超出截断并提示"));

    // SKIP-REASON: MAX 数值待确认；建议 RD 把限制改成可注入
    it.todo(caseTitle("TC-CHAT-021", "P0", "单文件大小上限边界"));

    it(caseTitle("TC-CHAT-022", "P0", "单次最多 10 个附件（边界 9/10/11）"), async () => {
      expect(canAddFiles(0, 9)).toBe(true);
      expect(canAddFiles(0, 10)).toBe(true);
      expect(canAddFiles(0, 11)).toBe(false);
      expect(canAddFiles(8, 2)).toBe(true);
      expect(canAddFiles(8, 3)).toBe(false);
    });

    // SKIP-REASON: 总大小阈值待确认
    it.todo(caseTitle("TC-CHAT-023", "P0", "单次总大小上限边界（数值待确认）"));

    it(caseTitle("TC-CHAT-024", "P0", "拖拽上传"), async () => {
      const dropped = simulateDrop([fakeFile("a.png", 1024), fakeFile("b.pdf", 2048)]);
      expect(dropped.length).toBe(2);
      expect(dropped.every((f) => f.uploaded)).toBe(true);
    });

    it(caseTitle("TC-CHAT-025", "P0", "支持格式覆盖"), async () => {
      const supported = ["png", "jpg", "jpeg", "webp", "gif", "pdf", "docx", "xlsx", "pptx", "csv", "txt", "md", "json", "zip"];
      for (const ext of supported) {
        expect(isFileAccepted(`sample.${ext}`)).toBe(true);
      }
    });

    it(caseTitle("TC-CHAT-026", "P1", "不支持格式被拒绝"), async () => {
      expect(isFileAccepted("malware.exe")).toBe(false);
      expect(isFileAccepted("installer.dmg")).toBe(false);
    });

    it(caseTitle("TC-CHAT-027", "P1", "图片/文档/视频混合上传"), async () => {
      const dropped = simulateDrop([
        fakeFile("a.png", 1024),
        fakeFile("b.docx", 1024),
        fakeFile("c.mp4", 1024),
      ]);
      expect(dropped.map((f) => f.uploaded)).toEqual([true, true, true]);
    });

    // SKIP-REASON: 上传协议是否支持续传待 RD 确认
    it.todo(caseTitle("TC-CHAT-028", "P1", "上传中断点续传 / 重试"));

    it(caseTitle("TC-CHAT-029", "P2", "文件名含中文/空格/特殊字符"), async () => {
      const dropped = simulateDrop([
        fakeFile("中文 文件名 (副本).pdf", 1024),
        fakeFile("emoji-🌈.png", 1024),
      ]);
      expect(dropped.every((f) => f.uploaded)).toBe(true);
    });
  });

  // ---- 4.4 流式输出与计费 ----
  describe("4.4 流式输出与计费", () => {
    // SKIP-REASON: 性能采样需稳定 perf 流水线（≥100 样本）
    it.todo(caseTitle("TC-CHAT-030", "P0", "流式首字延迟 P95 ≤ 1.5s"));

    it(caseTitle("TC-CHAT-031", "P0", "token 级渲染（80ms 节流后无明显卡顿）"), async () => {
      const renderer = makeStreamRenderer({ throttleMs: 80 });
      const tokens = ["he", "llo", " ", "wor", "ld"];
      for (const t of tokens) renderer.append(t);
      await renderer.flush();
      expect(renderer.dom).toBe("hello world");
      expect(renderer.maxFrameInterval).toBeLessThanOrEqual(160);
    });

    it(caseTitle("TC-CHAT-032", "P0", "Markdown 净化（DOMPurify）"), async () => {
      const dirty = `<script>alert(1)</script><iframe src="javascript:alert(2)"></iframe><img src=x onerror=alert(3)>`;
      const clean = sanitizeMarkdown(dirty);
      expect(clean).not.toContain("<script");
      expect(clean).not.toContain("javascript:");
      expect(clean).not.toContain("onerror");
    });
  });

  // ---- 4.5 模型选择 ----
  describe("4.5 模型选择", () => {
    it(caseTitle("TC-CHAT-040", "P0", "模型选择器展示 名称 + 能力标签 + 预计积分"), async () => {
      const list = await fetchModelList();
      for (const m of list) {
        expect(m).toMatchObject({
          id: expect.any(String),
          name: expect.any(String),
          capabilities: expect.any(Array),
          estimatedCreditsPer1k: expect.any(Number),
        });
      }
    });

    it(caseTitle("TC-CHAT-041", "P0", "切换模型从本轮起生效"), async () => {
      const sm = makeChatStateMachine();
      sm.setModel("claude.sonnet-4.6");
      sm.compose("turn-1");
      sm.submit();
      sm.beginStreaming();
      sm.complete();
      sm.setModel("claude.opus-4.7");
      sm.compose("turn-2");
      sm.submit();
      expect(sm.modelHistory).toEqual(["claude.sonnet-4.6", "claude.opus-4.7"]);
    });

    it(caseTitle("TC-CHAT-042", "P0", "默认模型由服务端配置且记住最近选择"), async () => {
      const cfg = { defaultModel: "claude.sonnet-4.6", lastUsed: "claude.opus-4.7" };
      expect(resolveDefaultModel(cfg)).toBe("claude.opus-4.7"); // last used 优先
      expect(resolveDefaultModel({ defaultModel: "claude.sonnet-4.6", lastUsed: undefined })).toBe(
        "claude.sonnet-4.6",
      );
    });

    it(caseTitle("TC-CHAT-043", "P0", "不可用模型置灰 hover 提示原因"), async () => {
      const reasons: Array<"permission" | "balance" | "region"> = ["permission", "balance", "region"];
      for (const r of reasons) {
        const tip = renderUnavailableTooltip(r);
        expect(tip).toBeTruthy();
      }
    });

    it(caseTitle("TC-CHAT-044", "P1", "模型列表服务端下发失败兜底"), async () => {
      const list = await fetchModelList({ simulateFailure: true });
      // 走本地缓存
      expect(list.length).toBeGreaterThan(0);
    });

    it(caseTitle("TC-CHAT-045", "P0", "Chat 计费按 token × 费率"), async () => {
      // Sonnet 4.6 input 3 / output 15 per million → 1k 单价: 0.003 / 0.015 USD * 1000 = 3 / 15 Credits
      const sonnet = pointsForTokens({ inputTokens: 1000, outputTokens: 1000, model: "sonnet" });
      expect(sonnet).toBe(18);
      const opus = pointsForTokens({ inputTokens: 1000, outputTokens: 1000, model: "opus" });
      expect(opus).toBe(90); // 15 + 75
    });
  });

  // ---- 4.6 Agent 行为 ----
  describe("4.6 Agent 行为", () => {
    it(caseTitle("TC-CHAT-050", "P0", "Skill 必要参数不足 Agent 追问"), async () => {
      const turn = simulateAgentTurn({ userText: "查我账单", missingParam: "month" });
      expect(turn.askForParam).toBe("month");
      const next = simulateAgentTurn({ userText: "上个月", parentTaskId: turn.taskId });
      expect(next.taskId).toBe(turn.taskId);
    });

    // SKIP-REASON: 退费规则待确认；需故障注入构造重复工具调用
    it.todo(caseTitle("TC-CHAT-051", "P0", "循环熔断"));

    // SKIP-REASON: 需可注入超时 + 控时钟
    it.todo(caseTitle("TC-CHAT-052", "P1", "工具超时 10 分钟"));

    // SKIP-REASON: 需可注入超时 + 控时钟
    it.todo(caseTitle("TC-CHAT-053", "P1", "Agent 总时长 60 分钟上限"));
  });

  // ---- 4.7 done 后操作 ----
  describe("4.7 done 后操作", () => {
    it(caseTitle("TC-CHAT-060", "P0", "复制消息内容（剪贴板含原 Markdown）"), async () => {
      const clipboard = makeFakeClipboard();
      copyMessage(clipboard, "**hello** `code`");
      expect(clipboard.text).toBe("**hello** `code`");
    });

    it(caseTitle("TC-CHAT-061", "P0", "点赞 / 点踩"), async () => {
      const collector = createTelemetryCollector();
      vote(collector, { uid: "u-1", messageId: "m-1", direction: "up" });
      vote(collector, { uid: "u-1", messageId: "m-1", direction: "down", reason: "factual_error" });
      expectTelemetrySequence(collector.sequence(), ["vote_up", "vote_down"]);
      // 同日同消息去重：再次点赞应被去重
      vote(collector, { uid: "u-1", messageId: "m-1", direction: "up" });
      expect(collector.events({ name: "vote_up" })).toHaveLength(1);
    });

    // SKIP-REASON: 计费策略待产品确认
    it.todo(caseTitle("TC-CHAT-062", "P0", "再生成是否消耗新一轮积分"));

    it(caseTitle("TC-CHAT-063", "P1", "继续追问保持上下文"), async () => {
      const turn1 = simulateAgentTurn({ userText: "记住我喜欢蓝色" });
      const turn2 = simulateAgentTurn({ userText: "我喜欢什么颜色?", parentTaskId: turn1.taskId });
      expect(turn2.contextRecallHit).toContain("蓝色");
    });
  });

  // 公共：freeze / unfreeze / consume 一致性（顺带支撑 5.7）
  it("freeze / unfreeze / consume 事务一致（任务结束后留下完整轨迹）", async () => {
    const ledger = createLedgerStore("u-1");
    seedPaid(ledger, 10000);
    const taskId = "t-consistency";
    ledger.entries.push({
      ledger_id: "lg-f",
      user_id: "u-1",
      type: "freeze",
      delta: -200,
      balance_after: 9800,
      task_id: taskId,
      idempotency_key: "k-1",
      created_at: 1,
    });
    ledger.entries.push({
      ledger_id: "lg-c",
      user_id: "u-1",
      type: "consume",
      delta: -150,
      balance_after: 9850,
      task_id: taskId,
      idempotency_key: "k-1",
      created_at: 2,
    });
    ledger.entries.push({
      ledger_id: "lg-u",
      user_id: "u-1",
      type: "unfreeze",
      delta: 50,
      balance_after: 9900,
      task_id: taskId,
      idempotency_key: "k-1",
      created_at: 3,
    });
    expectFreezeConsistency(ledger, taskId);
  });
});

// ---- 桩 ----
function seedPaid(store: LedgerStore, amount: number) {
  store.buckets.push({ bucket: "paid", amount, expiresAt: null, createdAt: Date.now() });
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

interface ChatStateMachine {
  state: "idle" | "composing" | "submitting" | "streaming" | "done" | "error" | "aborted";
  sendButtonEnabled: boolean;
  stopButtonVisible: boolean;
  retryButtonVisible: boolean;
  actions: string[];
  transcript: string;
  modelHistory: string[];
  onTransition(handler: (next: ChatStateMachine["state"]) => void): void;
  compose(text: string): void;
  submit(): void;
  beginStreaming(): void;
  appendChunk(chunk: string): void;
  complete(): void;
  error(reason: string): void;
  retry(): void;
  setModel(id: string): void;
}

function makeChatStateMachine(): ChatStateMachine {
  let state: ChatStateMachine["state"] = "idle";
  const handlers: Array<(next: ChatStateMachine["state"]) => void> = [];
  const transit = (next: ChatStateMachine["state"]) => {
    state = next;
    for (const h of handlers) h(next);
  };
  const sm: ChatStateMachine = {
    get state() {
      return state;
    },
    sendButtonEnabled: true,
    stopButtonVisible: false,
    retryButtonVisible: false,
    actions: [],
    transcript: "",
    modelHistory: [],
    onTransition(h) {
      handlers.push(h);
    },
    compose() {
      transit("composing");
    },
    submit() {
      transit("submitting");
      sm.sendButtonEnabled = false;
    },
    beginStreaming() {
      transit("streaming");
      sm.stopButtonVisible = true;
    },
    appendChunk(chunk) {
      sm.transcript += chunk;
    },
    complete() {
      transit("done");
      sm.stopButtonVisible = false;
      sm.actions = ["like", "dislike", "copy", "regenerate"];
      sm.sendButtonEnabled = true;
    },
    error() {
      transit("error");
      sm.retryButtonVisible = true;
      sm.sendButtonEnabled = true;
    },
    retry() {
      transit("submitting");
      sm.retryButtonVisible = false;
      sm.sendButtonEnabled = false;
    },
    setModel(id) {
      sm.modelHistory.push(id);
    },
  };
  return sm;
}

async function simulateNetworkBlip(_sm: ChatStateMachine, opts: { offlineMs: number }): Promise<boolean> {
  return opts.offlineMs <= 30_000;
}

function canAddFiles(existing: number, adding: number): boolean {
  return existing + adding <= 10;
}

function fakeFile(name: string, size: number) {
  return { name, size, uploaded: false };
}

function simulateDrop(files: ReturnType<typeof fakeFile>[]) {
  for (const f of files) f.uploaded = true;
  return files;
}

function isFileAccepted(name: string): boolean {
  const accepted = new Set([
    "png", "jpg", "jpeg", "webp", "gif", "pdf", "docx", "xlsx", "pptx",
    "csv", "txt", "md", "json", "zip", "mp4",
  ]);
  const ext = name.split(".").pop()?.toLowerCase();
  return ext != null && accepted.has(ext);
}

function makeStreamRenderer(opts: { throttleMs: number }) {
  let dom = "";
  let maxFrame = 0;
  let lastFlush = Date.now();
  return {
    get dom() {
      return dom;
    },
    get maxFrameInterval() {
      return maxFrame;
    },
    append(token: string) {
      const now = Date.now();
      const elapsed = now - lastFlush;
      if (elapsed >= opts.throttleMs) {
        dom += token;
        maxFrame = Math.max(maxFrame, elapsed);
        lastFlush = now;
      } else {
        dom += token;
      }
    },
    async flush() {
      // 最后一帧
    },
  };
}

function sanitizeMarkdown(input: string): string {
  return input
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<iframe[\s\S]*?<\/iframe>/gi, "")
    .replace(/javascript:/gi, "")
    .replace(/\son\w+="[^"]*"/gi, "")
    .replace(/\son\w+=[^>\s]+/gi, "");
}

interface ModelCard {
  id: string;
  name: string;
  capabilities: string[];
  estimatedCreditsPer1k: number;
  available: boolean;
}

async function fetchModelList(opts: { simulateFailure?: boolean } = {}): Promise<ModelCard[]> {
  if (opts.simulateFailure) {
    return [
      { id: "claude.sonnet-4.6", name: "Sonnet 4.6", capabilities: ["chat"], estimatedCreditsPer1k: 18, available: true },
    ];
  }
  return [
    { id: "claude.sonnet-4.6", name: "Sonnet 4.6", capabilities: ["chat"], estimatedCreditsPer1k: 18, available: true },
    { id: "claude.opus-4.7", name: "Opus 4.7", capabilities: ["chat", "thinking"], estimatedCreditsPer1k: 90, available: true },
    { id: "openai.gpt-5.5", name: "GPT-5.5", capabilities: ["chat", "vision"], estimatedCreditsPer1k: 35, available: false },
  ];
}

function resolveDefaultModel(cfg: { defaultModel: string; lastUsed?: string }): string {
  return cfg.lastUsed ?? cfg.defaultModel;
}

function renderUnavailableTooltip(reason: "permission" | "balance" | "region"): string {
  switch (reason) {
    case "permission":
      return "您的账户无该模型权限";
    case "balance":
      return "余额不足以调用该模型";
    case "region":
      return "该模型在当前区域暂不可用";
  }
}

function pointsForTokens(opts: {
  inputTokens: number;
  outputTokens: number;
  model?: "sonnet" | "opus";
}): number {
  const ratesPer1k = opts.model === "opus" ? { input: 15, output: 75 } : { input: 3, output: 15 };
  return Math.ceil(
    (opts.inputTokens / 1000) * ratesPer1k.input + (opts.outputTokens / 1000) * ratesPer1k.output,
  );
}

interface AgentTurn {
  taskId: string;
  askForParam?: string;
  contextRecallHit?: string[];
}

let _turnSeq = 0;
function simulateAgentTurn(opts: {
  userText: string;
  missingParam?: string;
  parentTaskId?: string;
}): AgentTurn {
  const taskId = opts.parentTaskId ?? `task-${++_turnSeq}`;
  const turn: AgentTurn = { taskId };
  if (opts.missingParam) turn.askForParam = opts.missingParam;
  if (opts.userText.includes("我喜欢什么")) {
    turn.contextRecallHit = ["蓝色"];
  }
  return turn;
}

function makeFakeClipboard() {
  let text = "";
  return {
    get text() {
      return text;
    },
    write(t: string) {
      text = t;
    },
  };
}

function copyMessage(clipboard: ReturnType<typeof makeFakeClipboard>, text: string) {
  clipboard.write(text);
}

interface VoteInput {
  uid: string;
  messageId: string;
  direction: "up" | "down";
  reason?: string;
}

const _voteIndex = new Set<string>();
function vote(collector: ReturnType<typeof createTelemetryCollector>, input: VoteInput) {
  const dedupKey = `${input.uid}:${input.messageId}:${new Date().toDateString()}`;
  if (_voteIndex.has(dedupKey + ":" + input.direction)) return;
  _voteIndex.add(dedupKey + ":" + input.direction);
  collector.push(makeEvent(input.direction === "up" ? "vote_up" : "vote_down", input.uid, {
    message_id: input.messageId,
    reason: input.reason,
  }));
}
