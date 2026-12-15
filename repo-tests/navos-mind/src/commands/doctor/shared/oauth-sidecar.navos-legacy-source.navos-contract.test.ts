/**
 * Navos 升级契约测试（测试团队编写，随 run_repo_contract_tests.sh 临时复制进待测 worktree 执行，不入产品仓）。
 *
 * 被测：src/commands/doctor/shared/oauth-sidecar.navos-legacy-source.ts
 * 背景：上游把 OAuth 边车（auth-profiles/<ref>.json，AES-256-GCM）的读取从核心里拿掉了，Navos 用 NAVOS PATCH
 *       保留，用于升级时把「旧版把 model-provider OAuth 令牌拆到边车里的用户」搬回内联存储。
 *       注意：这是模型提供方（openai-codex）的 OAuth 令牌，不是 Navos 账号登录态（账号登录态在 Electron userData 的 localStorage）。
 *
 * 加密参数完全按文件内注释的「Legacy #79006 compatibility」复刻：key = sha256("openclaw:auth-profile-oauth:"+seed)，
 * AAD = ref.id \0 profileId \0 provider。如果有人改了派生方式，这里的解密用例会失败 —— 这正是要锁住的契约。
 */
import { createCipheriv, createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  isLegacyOAuthRef,
  isLegacyOAuthSidecarPayload,
  loadLegacyOAuthSidecarMaterial,
  resolveLegacyOAuthSidecarPath,
  type LegacyOAuthRef,
} from "./oauth-sidecar.navos-legacy-source.js";

const REF: LegacyOAuthRef = {
  source: "openclaw-credentials",
  provider: "openai-codex",
  id: "0123456789abcdef0123456789abcdef",
};
const PROFILE_ID = "openai-codex:default";
const PROVIDER = "openai-codex";
const SEED = "navos-contract-seed";

let stateDir: string;
let homeDir: string;
let env: NodeJS.ProcessEnv;

function encrypt(material: Record<string, string>, opts?: { seed?: string; ref?: LegacyOAuthRef; profileId?: string }) {
  const key = createHash("sha256")
    .update(`openclaw:auth-profile-oauth:${opts?.seed ?? SEED}`)
    .digest();
  const iv = Buffer.alloc(12, 7);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(`${(opts?.ref ?? REF).id}\0${opts?.profileId ?? PROFILE_ID}\0${PROVIDER}`, "utf8"));
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(material), "utf8"), cipher.final()]);
  return {
    algorithm: "aes-256-gcm" as const,
    iv: iv.toString("base64url"),
    tag: cipher.getAuthTag().toString("base64url"),
    ciphertext: ciphertext.toString("base64url"),
  };
}

function writeSidecar(body: unknown, ref: LegacyOAuthRef = REF) {
  const file = resolveLegacyOAuthSidecarPath(ref, env);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(body));
  return file;
}

beforeEach(() => {
  stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "navos-oauth-sidecar-state-"));
  homeDir = fs.mkdtempSync(path.join(os.tmpdir(), "navos-oauth-sidecar-home-"));
  // 显式 env：不读真实 HOME，不触发 macOS Keychain（allowKeychainPrompt:false）。
  // HOME 必须与 stateDir 分开：被测代码会排除「位于 stateDir 内」的密钥文件候选路径。
  env = {
    HOME: homeDir,
    USERPROFILE: homeDir,
    APPDATA: path.join(homeDir, "AppData", "Roaming"),
    XDG_CONFIG_HOME: path.join(homeDir, ".config"),
    OPENCLAW_STATE_DIR: stateDir,
    OPENCLAW_AUTH_PROFILE_SECRET_KEY: SEED,
  };
});

afterEach(() => {
  fs.rmSync(stateDir, { recursive: true, force: true });
  fs.rmSync(homeDir, { recursive: true, force: true });
});

describe("resolveLegacyOAuthSidecarPath / isLegacyOAuthRef", () => {
  it("边车路径位于 <stateDir>/credentials/auth-profiles/<ref.id>.json", () => {
    expect(resolveLegacyOAuthSidecarPath(REF, env)).toBe(
      path.join(stateDir, "credentials", "auth-profiles", `${REF.id}.json`),
    );
  });

  it("OPENCLAW_OAUTH_DIR 可覆盖凭据目录", () => {
    const custom = path.join(stateDir, "custom-oauth");
    expect(resolveLegacyOAuthSidecarPath(REF, { ...env, OPENCLAW_OAUTH_DIR: custom })).toBe(
      path.join(custom, "auth-profiles", `${REF.id}.json`),
    );
  });

  it("只识别 source/provider 正确且 id 为 32 位小写十六进制的引用", () => {
    expect(isLegacyOAuthRef(REF)).toBe(true);
    expect(isLegacyOAuthRef({ ...REF, id: "ABC" })).toBe(false);
    expect(isLegacyOAuthRef({ ...REF, id: REF.id.toUpperCase() })).toBe(false);
    expect(isLegacyOAuthRef({ ...REF, provider: "other" })).toBe(false);
    expect(isLegacyOAuthRef({ ...REF, source: "x" })).toBe(false);
    expect(isLegacyOAuthRef(null)).toBe(false);
    expect(isLegacyOAuthRef("0123456789abcdef0123456789abcdef")).toBe(false);
  });
});

describe("isLegacyOAuthSidecarPayload", () => {
  it("加密信封与明文令牌两种形态都算边车", () => {
    expect(
      isLegacyOAuthSidecarPayload({ version: 1, profileId: PROFILE_ID, provider: PROVIDER, encrypted: encrypt({ access: "a" }) }),
    ).toBe(true);
    expect(isLegacyOAuthSidecarPayload({ version: 1, profileId: PROFILE_ID, provider: PROVIDER, access: "a" })).toBe(true);
  });

  it.each([
    ["非对象", "str"],
    ["版本不对", { version: 2, profileId: PROFILE_ID, provider: PROVIDER, access: "a" }],
    ["缺 profileId", { version: 1, provider: PROVIDER, access: "a" }],
    ["provider 不是 openai-codex", { version: 1, profileId: PROFILE_ID, provider: "x", access: "a" }],
    ["既无信封也无令牌", { version: 1, profileId: PROFILE_ID, provider: PROVIDER }],
    ["信封算法不对", { version: 1, profileId: PROFILE_ID, provider: PROVIDER, encrypted: { ...encrypt({ access: "a" }), algorithm: "aes-128-gcm" } }],
    ["令牌全是空白", { version: 1, profileId: PROFILE_ID, provider: PROVIDER, access: "  ", refresh: "" }],
  ])("拒绝：%s", (_name, raw) => {
    expect(isLegacyOAuthSidecarPayload(raw)).toBe(false);
  });
});

describe("loadLegacyOAuthSidecarMaterial", () => {
  const load = (extra?: Partial<Parameters<typeof loadLegacyOAuthSidecarMaterial>[0]>) =>
    loadLegacyOAuthSidecarMaterial({ ref: REF, profileId: PROFILE_ID, provider: PROVIDER, allowKeychainPrompt: false, env, ...extra });

  it("解密加密边车：access / refresh / idToken 全部还原", () => {
    writeSidecar({
      version: 1,
      profileId: PROFILE_ID,
      provider: PROVIDER,
      encrypted: encrypt({ access: "acc-1", refresh: "ref-1", idToken: "id-1" }),
    });
    expect(load()).toEqual({ access: "acc-1", refresh: "ref-1", idToken: "id-1" });
  });

  it("明文边车直接读取：纯空白字段被丢弃，非空字段原样保留（不裁剪）", () => {
    writeSidecar({ version: 1, profileId: PROFILE_ID, provider: PROVIDER, access: " acc ", refresh: "   " });
    expect(load()).toEqual({ access: " acc " });
  });

  it("边车文件不存在 → null（不抛错）", () => {
    expect(load()).toBeNull();
  });

  it("边车内容不是对象 → null", () => {
    writeSidecar(["not", "an", "object"]);
    expect(load()).toBeNull();
  });

  it("profileId / provider / version 任一不匹配 → null，不会把别人的令牌交给当前 profile", () => {
    const body = { version: 1, profileId: PROFILE_ID, provider: PROVIDER, encrypted: encrypt({ access: "x" }) };
    writeSidecar(body);
    expect(load({ profileId: "openai-codex:other" })).toBeNull();
    expect(load({ provider: "other" })).toBeNull();
    writeSidecar({ ...body, version: 2 });
    expect(load()).toBeNull();
  });

  it("密钥种子不对 → null（解密失败不泄露半截数据）", () => {
    writeSidecar({ version: 1, profileId: PROFILE_ID, provider: PROVIDER, encrypted: encrypt({ access: "x" }, { seed: "another-seed" }) });
    expect(load()).toBeNull();
  });

  it("AAD 绑定了 ref.id：把别的 ref 加密的密文拷过来 → null", () => {
    const other: LegacyOAuthRef = { ...REF, id: "ffffffffffffffffffffffffffffffff" };
    writeSidecar({ version: 1, profileId: PROFILE_ID, provider: PROVIDER, encrypted: encrypt({ access: "x" }, { ref: other }) });
    expect(load()).toBeNull();
  });

  it("密文或认证标签被篡改 → null", () => {
    const enc = encrypt({ access: "x" });
    const flip = (s: string) => (s[0] === "A" ? "B" : "A") + s.slice(1);
    writeSidecar({ version: 1, profileId: PROFILE_ID, provider: PROVIDER, encrypted: { ...enc, ciphertext: flip(enc.ciphertext) } });
    expect(load()).toBeNull();
    writeSidecar({ version: 1, profileId: PROFILE_ID, provider: PROVIDER, encrypted: { ...enc, tag: flip(enc.tag) } });
    expect(load()).toBeNull();
  });

  it("解密出来的 JSON 里没有任何有效令牌 → null", () => {
    writeSidecar({ version: 1, profileId: PROFILE_ID, provider: PROVIDER, encrypted: encrypt({ access: "", refresh: "  " }) });
    expect(load()).toBeNull();
  });

  it("密钥也可来自旧版密钥文件（按平台取第一个不在 stateDir 内的候选路径）", () => {
    // 与被测代码一致：darwin ~/Library/Application Support/OpenClaw；win32 %APPDATA%\\OpenClaw；其余 $XDG_CONFIG_HOME/openclaw
    const keyDir =
      process.platform === "darwin"
        ? path.join(homeDir, "Library", "Application Support", "OpenClaw")
        : process.platform === "win32"
          ? path.join(homeDir, "AppData", "Roaming", "OpenClaw")
          : path.join(homeDir, ".config", "openclaw");
    fs.mkdirSync(keyDir, { recursive: true });
    fs.writeFileSync(path.join(keyDir, "auth-profile-secret-key"), "file-seed\n");
    writeSidecar({ version: 1, profileId: PROFILE_ID, provider: PROVIDER, encrypted: encrypt({ access: "from-file" }, { seed: "file-seed" }) });
    const { OPENCLAW_AUTH_PROFILE_SECRET_KEY: _drop, ...envNoSeed } = env;
    expect(load({ env: envNoSeed })).toEqual({ access: "from-file" });
  });

  it("密钥文件位于 stateDir 内时被忽略（防止从被迁移的目录里取密钥）", () => {
    const inside = { ...env, HOME: stateDir, USERPROFILE: stateDir };
    const keyDir =
      process.platform === "darwin"
        ? path.join(stateDir, "Library", "Application Support", "OpenClaw")
        : process.platform === "win32"
          ? path.join(stateDir, "AppData", "Roaming", "OpenClaw")
          : path.join(stateDir, ".config", "openclaw");
    fs.mkdirSync(keyDir, { recursive: true });
    fs.writeFileSync(path.join(keyDir, "auth-profile-secret-key"), "file-seed\n");
    writeSidecar({ version: 1, profileId: PROFILE_ID, provider: PROVIDER, encrypted: encrypt({ access: "x" }, { seed: "file-seed" }) });
    const { OPENCLAW_AUTH_PROFILE_SECRET_KEY: _drop, ...envNoSeed } = inside;
    expect(load({ env: envNoSeed })).toBeNull();
  });
});
