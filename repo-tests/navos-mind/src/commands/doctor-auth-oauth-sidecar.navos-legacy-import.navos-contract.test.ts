/**
 * Navos 升级契约测试：doctor 把「旧版拆到边车文件里的 openai-codex OAuth 令牌」搬回 auth-profiles.json 内联凭据。
 * 被测：doctor-auth-oauth-sidecar.navos-legacy-import.ts（maybeRepairLegacyOAuthSidecarProfiles）
 * 注意：这是模型提供方 openai-codex 的令牌，不是 Navos 账号登录态。
 * 关键安全契约：只删「成功迁移」的边车；解不开的、无人引用的边车一律保留；用户拒绝则什么都不动；改写前必须留备份。
 */
import { createCipheriv, createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { maybeRepairLegacyOAuthSidecarProfiles } from "./doctor-auth-oauth-sidecar.navos-legacy-import.js";

const REF_ID = "0123456789abcdef0123456789abcdef";
const REF2_ID = "fedcba9876543210fedcba9876543210";
const SEED = "navos-doctor-seed";
const PROFILE = "openai-codex:default";
const PROVIDER = "openai-codex";

let home: string;
let stateDir: string;
let env: NodeJS.ProcessEnv;
let authPath: string;

const ref = (id: string) => ({ source: "openclaw-credentials", provider: PROVIDER, id });
function encrypt(material: Record<string, string>, id: string, seed = SEED) {
  const key = createHash("sha256").update(`openclaw:auth-profile-oauth:${seed}`).digest();
  const iv = Buffer.alloc(12, 3);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(`${id}\0${PROFILE}\0${PROVIDER}`, "utf8"));
  const ct = Buffer.concat([cipher.update(JSON.stringify(material), "utf8"), cipher.final()]);
  return { algorithm: "aes-256-gcm", iv: iv.toString("base64url"), tag: cipher.getAuthTag().toString("base64url"), ciphertext: ct.toString("base64url") };
}
const sidecarPath = (id: string) => path.join(stateDir, "credentials", "auth-profiles", `${id}.json`);
function writeSidecar(id: string, encrypted: unknown, profileId = PROFILE) {
  fs.mkdirSync(path.dirname(sidecarPath(id)), { recursive: true });
  fs.writeFileSync(sidecarPath(id), JSON.stringify({ version: 1, profileId, provider: PROVIDER, encrypted }));
}
function writeAuth(profiles: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  fs.mkdirSync(path.dirname(authPath), { recursive: true });
  fs.writeFileSync(authPath, JSON.stringify({ ...extra, profiles }));
}
const readAuth = () => JSON.parse(fs.readFileSync(authPath, "utf8"));
const agree = (value: boolean) => ({ confirmAutoFix: vi.fn(async () => value) });
const run = (prompter = agree(true)) =>
  maybeRepairLegacyOAuthSidecarProfiles({ cfg: {} as never, prompter: prompter as never, env, emitNotes: false, now: () => 1_700_000_000_000 });

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "navos-doctor-oauth-"));
  stateDir = path.join(home, ".navos");
  fs.mkdirSync(stateDir, { recursive: true });
  env = { HOME: home, USERPROFILE: home, OPENCLAW_STATE_DIR: stateDir, OPENCLAW_AUTH_PROFILE_SECRET_KEY: SEED };
  // 共享 main 的旧版 auth-profiles.json 位置（由被测代码的 resolveLegacyAuthProfilesPath 决定，这里以实际探测为准）
  authPath = path.join(stateDir, "agents", "main", "agent", "auth-profiles.json");
});
afterEach(() => {
  fs.rmSync(home, { recursive: true, force: true });
});

describe("maybeRepairLegacyOAuthSidecarProfiles", () => {
  it("什么都没有 → 无检测、无变更，且不会向用户提问", async () => {
    const prompter = agree(true);
    const result = await run(prompter);
    expect(result).toEqual({ detected: [], changes: [], warnings: [] });
    expect(prompter.confirmAutoFix).not.toHaveBeenCalled();
  });

  it("成功迁移：令牌写回内联凭据、去掉 oauthRef、先留 .bak 备份、迁移成功的边车被删除", async () => {
    writeSidecar(REF_ID, encrypt({ access: "A1", refresh: "R1", idToken: "I1" }, REF_ID));
    writeAuth({ [PROFILE]: { type: "oauth", provider: PROVIDER, oauthRef: ref(REF_ID) } });
    const result = await run();
    expect(result.warnings).toEqual([]);
    expect(result.changes.join("\n")).toMatch(/Migrated 1 legacy Codex OAuth profile .* to inline credentials \(backup: .*oauth-ref\.1700000000000\.bak\)/);
    const entry = readAuth().profiles[PROFILE];
    expect(entry).toMatchObject({ type: "oauth", provider: PROVIDER, access: "A1", refresh: "R1", idToken: "I1" });
    expect(entry.oauthRef).toBeUndefined();
    expect(readAuth().version).toBeDefined();
    // 备份里仍是迁移前的内容（含 oauthRef）
    const backup = JSON.parse(fs.readFileSync(`${authPath}.oauth-ref.1700000000000.bak`, "utf8"));
    expect(backup.profiles[PROFILE].oauthRef).toBeDefined();
    expect(fs.existsSync(sidecarPath(REF_ID))).toBe(false);
  });

  it("用户拒绝 → 完全不动（文件、边车、备份都不产生），但仍报告检测到的文件", async () => {
    writeSidecar(REF_ID, encrypt({ access: "A1" }, REF_ID));
    writeAuth({ [PROFILE]: { type: "oauth", provider: PROVIDER, oauthRef: ref(REF_ID) } });
    const before = fs.readFileSync(authPath, "utf8");
    const result = await run(agree(false));
    expect(result.detected).toContain(authPath);
    expect(result.changes).toEqual([]);
    expect(fs.readFileSync(authPath, "utf8")).toBe(before);
    expect(fs.existsSync(sidecarPath(REF_ID))).toBe(true);
    expect(fs.readdirSync(path.dirname(authPath)).some((n) => n.endsWith(".bak"))).toBe(false);
  });

  it("解不开的边车（密钥不对）：告警「re-authenticate」，auth 文件与边车都原样保留", async () => {
    writeSidecar(REF_ID, encrypt({ access: "A1" }, REF_ID, "some-other-seed"));
    writeAuth({ [PROFILE]: { type: "oauth", provider: PROVIDER, oauthRef: ref(REF_ID) } });
    const before = fs.readFileSync(authPath, "utf8");
    const result = await run();
    expect(result.changes).toEqual([]);
    expect(result.warnings.join("\n")).toMatch(/Could not decrypt legacy OAuth sidecar for openai-codex:default .*re-authenticate this profile/);
    expect(fs.readFileSync(authPath, "utf8")).toBe(before);
    expect(fs.existsSync(sidecarPath(REF_ID))).toBe(true);
  });

  it("同一个边车被两个 profile 引用、其中一个解不开 → 共享边车不能删", async () => {
    writeSidecar(REF_ID, encrypt({ access: "A1" }, REF_ID));
    writeAuth({
      [PROFILE]: { type: "oauth", provider: PROVIDER, oauthRef: ref(REF_ID) },
      "openai-codex:second": { type: "oauth", provider: PROVIDER, oauthRef: ref(REF_ID) }, // AAD 绑定 profileId，此条必然解不开
    });
    const result = await run();
    expect(result.changes.join("\n")).toMatch(/Migrated 1 legacy Codex OAuth profile/);
    expect(result.warnings.join("\n")).toMatch(/Could not decrypt legacy OAuth sidecar for openai-codex:second/);
    expect(fs.existsSync(sidecarPath(REF_ID))).toBe(true);
  });

  it("无人引用的边车：只告警并保留（别的 agent 目录可能还在用）；有效边车才算，垃圾文件忽略", async () => {
    writeSidecar(REF2_ID, encrypt({ access: "x" }, REF2_ID));
    fs.writeFileSync(path.join(path.dirname(sidecarPath(REF2_ID)), "not-a-ref.json"), "{}");
    fs.writeFileSync(path.join(path.dirname(sidecarPath(REF2_ID)), `${"a".repeat(32)}.json`), "{\"hello\":1}");
    const prompter = agree(true);
    const result = await run(prompter);
    expect(result.detected).toEqual([sidecarPath(REF2_ID)]);
    expect(result.warnings.join("\n")).toMatch(/Found 1 unreferenced legacy Codex OAuth sidecar credential file; left in place/);
    expect(fs.existsSync(sidecarPath(REF2_ID))).toBe(true);
    expect(prompter.confirmAutoFix).not.toHaveBeenCalled(); // 只有无引用边车时不弹确认（本来就是空操作）
  });

  it("只处理 type=oauth 且 provider 与 oauthRef.provider 一致的 profile；其它 profile 原样不动", async () => {
    writeSidecar(REF_ID, encrypt({ access: "A1" }, REF_ID));
    writeAuth({
      [PROFILE]: { type: "oauth", provider: PROVIDER, oauthRef: ref(REF_ID) },
      "anthropic:key": { type: "api_key", provider: "anthropic", key: "sk-keep" },
      "openai-codex:mismatch": { type: "oauth", provider: "someone-else", oauthRef: ref(REF2_ID) },
    });
    await run();
    const profiles = readAuth().profiles;
    expect(profiles["anthropic:key"]).toEqual({ type: "api_key", provider: "anthropic", key: "sk-keep" });
    expect(profiles["openai-codex:mismatch"].oauthRef).toBeDefined();
  });

  it("幂等：迁完再跑一次，不再检测到任何东西、不再提问", async () => {
    writeSidecar(REF_ID, encrypt({ access: "A1" }, REF_ID));
    writeAuth({ [PROFILE]: { type: "oauth", provider: PROVIDER, oauthRef: ref(REF_ID) } });
    await run();
    const prompter = agree(true);
    const second = await run(prompter);
    expect(second).toEqual({ detected: [], changes: [], warnings: [] });
    expect(prompter.confirmAutoFix).not.toHaveBeenCalled();
  });
});
