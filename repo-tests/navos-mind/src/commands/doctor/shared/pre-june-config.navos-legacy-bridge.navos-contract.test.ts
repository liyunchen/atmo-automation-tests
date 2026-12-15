/**
 * Navos 升级契约测试：5.27 用户的 navos.json（OpenClaw 2026-06 之前的配置键）在内存里被改写为新键。
 * 被测：pre-june-config.navos-legacy-bridge.ts（applyNavosPreJuneConfigBridge）、retired-state.navos-legacy-policy.ts
 * 语义以文件头注释为准（对齐 OpenClaw v2026.9.6 legacy-config-migrations）。幂等性是核心契约：第二次执行必须零变更。
 */
import { describe, expect, it } from "vitest";
import { navosAllowsRetiredStateLabel, navosRefusesRetiredState } from "../../../infra/navos-legacy/retired-state.navos-legacy-policy.js";
import { applyNavosPreJuneConfigBridge } from "./pre-june-config.navos-legacy-bridge.js";

const clone = <T>(v: T): T => structuredClone(v);

describe("applyNavosPreJuneConfigBridge", () => {
  it("空配置 / 不相关配置 → 无变更", () => {
    expect(applyNavosPreJuneConfigBridge({})).toEqual({ changes: [], unresolved: [] });
    expect(applyNavosPreJuneConfigBridge({ models: { providers: {} }, agents: { defaults: { model: "x" } } })).toEqual({ changes: [], unresolved: [] });
  });

  it("删除已退役的 gateway.webchat 与 channels.webchat，其它渠道不动", () => {
    const raw: Record<string, any> = { gateway: { webchat: { a: 1 }, port: 1 }, channels: { webchat: {}, feishu: { enabled: true } } };
    const result = applyNavosPreJuneConfigBridge(raw);
    expect(raw.gateway).toEqual({ port: 1 });
    expect(raw.channels).toEqual({ feishu: { enabled: true } });
    expect(result.changes).toEqual(["Removed retired gateway.webchat config.", "Removed retired channels.webchat config."]);
  });

  it("飞书账号 botName → name；name 已存在时只删 botName（不覆盖用户显式值）", () => {
    const raw: Record<string, any> = {
      channels: { feishu: { accounts: { a: { botName: "Bot A" }, b: { botName: "old", name: "keep" }, c: { name: "only-name" } } } },
    };
    const result = applyNavosPreJuneConfigBridge(raw);
    expect(raw.channels.feishu.accounts).toEqual({ a: { name: "Bot A" }, b: { name: "keep" }, c: { name: "only-name" } });
    expect(result.changes).toContain("Moved channels.feishu.accounts.a.botName → channels.feishu.accounts.a.name.");
    expect(result.changes).toContain("Removed channels.feishu.accounts.b.botName (channels.feishu.accounts.b.name already set).");
  });

  it("threadBindings.ttlHours → idleHours：session、各渠道及其账号；idleHours 已设置时仅删除 ttlHours", () => {
    const raw: Record<string, any> = {
      session: { threadBindings: { ttlHours: 24 } },
      channels: {
        discord: { threadBindings: { ttlHours: 8 }, accounts: { x: { threadBindings: { ttlHours: 2, idleHours: 5 } } } },
        telegram: { threadBindings: { ttlHours: 1 } },
      },
    };
    const result = applyNavosPreJuneConfigBridge(raw);
    expect(raw.session.threadBindings).toEqual({ idleHours: 24 });
    expect(raw.channels.discord.threadBindings).toEqual({ idleHours: 8 });
    expect(raw.channels.discord.accounts.x.threadBindings).toEqual({ idleHours: 5 });
    expect(raw.channels.telegram.threadBindings).toEqual({ idleHours: 1 });
    expect(result.changes.some((c) => c.startsWith("Removed channels.discord.accounts.x.threadBindings.ttlHours"))).toBe(true);
  });

  it("sandbox.perSession(boolean) → sandbox.scope，覆盖 defaults / entries / list 三种位置；非布尔值进 unresolved", () => {
    const raw: Record<string, any> = {
      agents: {
        defaults: { sandbox: { perSession: true } },
        entries: { a: { sandbox: { perSession: false } }, b: { sandbox: { perSession: true, scope: "agent" } } },
        list: [{ sandbox: { perSession: "yes" } }],
      },
    };
    const result = applyNavosPreJuneConfigBridge(raw);
    expect(raw.agents.defaults.sandbox).toEqual({ scope: "session" });
    expect(raw.agents.entries.a.sandbox).toEqual({ scope: "shared" });
    expect(raw.agents.entries.b.sandbox).toEqual({ scope: "agent" });
    expect(raw.agents.list[0].sandbox).toEqual({ perSession: "yes" });
    expect(result.unresolved).toEqual(["agents.list[0].sandbox.perSession"]);
  });

  it("embeddedPi → embeddedAgent：不存在则整体搬迁；存在则合并且保留用户显式值", () => {
    const raw: Record<string, any> = {
      agents: {
        defaults: { embeddedPi: { a: 1, nested: { x: 1 } } },
        entries: { e: { embeddedPi: { a: 1, nested: { y: 2 } }, embeddedAgent: { a: 99, nested: { x: 0 } } } },
      },
    };
    applyNavosPreJuneConfigBridge(raw);
    expect(raw.agents.defaults).toEqual({ embeddedAgent: { a: 1, nested: { x: 1 } } });
    expect(raw.agents.entries.e).toEqual({ embeddedAgent: { a: 99, nested: { x: 0, y: 2 } } });
  });

  it("合并时忽略 __proto__ / constructor / prototype，防原型污染", () => {
    const raw: Record<string, any> = {
      agents: { entries: { e: { embeddedAgent: { a: 1 }, embeddedPi: JSON.parse('{"__proto__":{"polluted":true},"constructor":{"x":1},"b":2}') } } },
    };
    applyNavosPreJuneConfigBridge(raw);
    expect(raw.agents.entries.e.embeddedAgent.b).toBe(2);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(Object.hasOwn(raw.agents.entries.e.embeddedAgent, "constructor")).toBe(false);
  });

  it("agent 条目 id 为 __proto__ 时被跳过", () => {
    const entries = JSON.parse('{"__proto__":{"sandbox":{"perSession":true}},"ok":{"sandbox":{"perSession":true}}}');
    const raw: Record<string, any> = { agents: { entries } };
    applyNavosPreJuneConfigBridge(raw);
    expect(raw.agents.entries.ok.sandbox).toEqual({ scope: "session" });
  });

  it("tools.toolSearch：mode code→tools；删除 codeTimeoutMs 与 compress；删完且没有其它配置时补 enabled:true", () => {
    const a: Record<string, any> = { tools: { toolSearch: { mode: "code", codeTimeoutMs: 5000, compress: ["x"] } } };
    const resultA = applyNavosPreJuneConfigBridge(a);
    expect(a.tools.toolSearch).toEqual({ mode: "tools" });
    expect(resultA.changes).toHaveLength(3);
    const b: Record<string, any> = { tools: { toolSearch: { codeTimeoutMs: 1 } } };
    applyNavosPreJuneConfigBridge(b);
    expect(b.tools.toolSearch).toEqual({ enabled: true });
    const c: Record<string, any> = { tools: { toolSearch: { codeTimeoutMs: 1, enabled: false } } };
    applyNavosPreJuneConfigBridge(c);
    expect(c.tools.toolSearch).toEqual({ enabled: false });
  });

  it("silentReply.internal / direct 在 agents.defaults 与各 surface 下被删，group 保留", () => {
    const raw: Record<string, any> = {
      agents: { defaults: { silentReply: { internal: "a", direct: "b", group: "keep" } } },
      surfaces: { web: { silentReply: { direct: "x" } }, __proto__x: { silentReply: { internal: "y" } } },
    };
    const result = applyNavosPreJuneConfigBridge(raw);
    expect(raw.agents.defaults.silentReply).toEqual({ group: "keep" });
    expect(raw.surfaces.web.silentReply).toEqual({});
    expect(result.changes.filter((c) => c.includes("silentReply")).length).toBe(4);
  });

  it("无法自动迁移的退役键只登记 unresolved，不擅自改动", () => {
    const raw: Record<string, any> = {
      heartbeat: { every: "5m" },
      routing: { allowFrom: ["x"], groupChat: {} },
      channels: { telegram: { requireMention: true } },
      agents: { defaults: { llm: { a: 1 }, embeddedHarness: {} } },
    };
    const before = clone(raw);
    const result = applyNavosPreJuneConfigBridge(raw);
    expect(raw).toEqual(before);
    expect(result.unresolved.sort()).toEqual(
      ["agents.defaults.embeddedHarness", "agents.defaults.llm", "channels.telegram.requireMention", "heartbeat", "routing.allowFrom", "routing.groupChat"].sort(),
    );
  });

  it("幂等：把一份「什么都有」的旧配置迁一次后，再迁一次零变更", () => {
    const raw: Record<string, any> = {
      gateway: { webchat: {} },
      channels: { webchat: {}, feishu: { accounts: { a: { botName: "n" } } }, discord: { threadBindings: { ttlHours: 3 } } },
      session: { threadBindings: { ttlHours: 4 } },
      agents: { defaults: { sandbox: { perSession: true }, embeddedPi: { k: 1 }, silentReply: { internal: "x" } } },
      tools: { toolSearch: { mode: "code", compress: [] } },
    };
    const first = applyNavosPreJuneConfigBridge(raw);
    expect(first.changes.length).toBeGreaterThan(5);
    const snapshot = clone(raw);
    expect(applyNavosPreJuneConfigBridge(raw)).toEqual({ changes: [], unresolved: [] });
    expect(raw).toEqual(snapshot);
  });
});

describe("retired-state 策略开关", () => {
  it("默认：四类退役状态（Cron state / OAuth credential sidecars / JSON delivery queues / Plugin install index）都允许导入", () => {
    for (const label of ["Cron state", "OAuth credential sidecars", "JSON delivery queues", "Plugin install index"]) {
      expect(navosAllowsRetiredStateLabel(label, {})).toBe(true);
    }
  });
  it("其它类别不在 Navos 放行名单内", () => {
    expect(navosAllowsRetiredStateLabel("Something else", {})).toBe(false);
  });
  it("OPENCLAW_NAVOS_REFUSE_RETIRED_STATE=1 恢复上游「拒绝」行为", () => {
    const env = { OPENCLAW_NAVOS_REFUSE_RETIRED_STATE: "1" };
    expect(navosRefusesRetiredState(env)).toBe(true);
    expect(navosAllowsRetiredStateLabel("Cron state", env)).toBe(false);
    expect(navosRefusesRetiredState({ OPENCLAW_NAVOS_REFUSE_RETIRED_STATE: "0" })).toBe(false);
  });
});
