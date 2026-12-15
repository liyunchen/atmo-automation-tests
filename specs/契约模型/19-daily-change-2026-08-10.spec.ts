import { describe, expect, it } from "vitest";
import { caseTitle, conditionalIt } from "../../fixtures/helpers.ts";
import {
  OAuthStateStore,
  LtcAccountStore,
  buildAuthorizeResponse,
  decryptUsername,
  encryptUsername,
  findLegacyUid,
  mapUiLocale,
  redactSensitive,
  resolveParentUid,
  usernameChecksum,
  validateClientState,
  validateLoginParams,
  type LegacyTables,
  type LtcUserInfo,
} from "../../fixtures/daily-change-2026-08-10.ts";

/**
 * Tecdo LTC 统一登录仓外契约模型。来源：navos-mind feat/ltc-login@371a47f1、
 * navos-mind-server feature/ltc-oauth@ffd701c5。L1 通过只表示契约锁定，不等于产品真测。
 */
const cfg = {
  baseUrl: "https://account.test.invalid",
  clientId: "navos-test",
  redirectUri: "https://callback.test.invalid/login/tecdo-ltc/callback",
};
const random = {
  verifier: "v".repeat(128),
  state: "a".repeat(64),
  nonce: "b".repeat(64),
};

function emptyLegacyTables(): LegacyTables {
  return {
    PHONE: new Map(),
    EMAIL: new Map(),
    GOOGLE: new Map(),
    FEISHU: new Map(),
  };
}

const baseUser: LtcUserInfo = {
  sub: "sub-001",
  nickname: "Tester",
  avatarUrl: "https://static.test.invalid/avatar.png",
  username: "tester@example.invalid",
  registerMethod: "EMAIL",
};

describe("2026-08-10 / 授权 URL、state 与客户端回调契约", () => {
  conditionalIt(null)(caseTitle("TC-AUTH-LTC-003", "P1", "语言代码映射"), () => {
    expect(mapUiLocale("zh-CN")).toBe("zh_CN");
    expect(mapUiLocale("en-US")).toBe("en_US");
  });

  conditionalIt(null)(caseTitle("TC-AUTH-LTC-006", "P0", "授权响应字段完整"), () => {
    const response = buildAuthorizeResponse(cfg, random, 1_000, "zh_CN");
    expect(response.state).toBe(random.state);
    expect(response.state_expire_at).toBe(1_600);
    expect(response.authorize_url).toContain("/oauth2/authorize?");
  });

  conditionalIt(null)(caseTitle("TC-AUTH-LTC-007", "P0", "OIDC+PKCE S256 参数完整"), () => {
    const response = buildAuthorizeResponse(cfg, random, 1_000, "en_US");
    const url = new URL(response.authorize_url);
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("client_id")).toBe(cfg.clientId);
    expect(url.searchParams.get("redirect_uri")).toBe(cfg.redirectUri);
    expect(url.searchParams.get("scope")).toBe("openid profile email");
    expect(url.searchParams.get("state")).toBe(random.state);
    expect(url.searchParams.get("nonce")).toBe(random.nonce);
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("code_challenge")).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(response.authorize_url).not.toContain(random.verifier);
    expect(response.authorize_url).not.toContain("client_secret");
  });

  conditionalIt(null)(caseTitle("TC-AUTH-LTC-008", "P0", "state 保存十分钟且请求隔离"), () => {
    const store = new OAuthStateStore();
    store.save("state-a", { verifier: "v-a", nonce: "n-a", returnUrl: "" }, 100);
    store.save("state-b", { verifier: "v-b", nonce: "n-b", returnUrl: "" }, 100);
    expect(store.consume("state-a", 699).nonce).toBe("n-a");
    expect(store.consume("state-b", 699).nonce).toBe("n-b");
  });

  conditionalIt(null)(caseTitle("TC-AUTH-LTC-012", "P0", "关键 OAuth 配置缺失即失败"), () => {
    expect(() => buildAuthorizeResponse({ ...cfg, clientId: "" }, random, 1_000)).toThrow("not configured");
    expect(() => buildAuthorizeResponse({ ...cfg, redirectUri: "" }, random, 1_000)).toThrow("not configured");
  });

  conditionalIt(null)(caseTitle("TC-AUTH-LTC-015", "P0", "客户端拒绝不匹配 state"), () => {
    expect(() => validateClientState("state-a", "state-b")).toThrow("INVALID_STATE");
    expect(() => validateClientState(null, "state-b")).toThrow("INVALID_STATE");
  });

  conditionalIt(null)(caseTitle("TC-AUTH-LTC-016", "P0", "未知或过期 state 被拒绝"), () => {
    const store = new OAuthStateStore();
    store.save("expired", { verifier: "v", nonce: "n", returnUrl: "" }, 100);
    expect(() => store.consume("unknown", 200)).toThrow("invalid or expired state");
    expect(() => store.consume("expired", 700)).toThrow("invalid or expired state");
  });

  conditionalIt(null)(caseTitle("TC-AUTH-LTC-017", "P0", "state 只可消费一次"), () => {
    const store = new OAuthStateStore();
    store.save("once", { verifier: "v", nonce: "n", returnUrl: "" }, 100);
    expect(store.consume("once", 200).nonce).toBe("n");
    expect(store.has("once")).toBe(false);
    expect(() => store.consume("once", 201)).toThrow("invalid or expired state");
  });

  conditionalIt(null)(caseTitle("TC-AUTH-LTC-018", "P0", "code/state 必填"), () => {
    expect(() => validateLoginParams(null)).toThrow();
    expect(() => validateLoginParams({ tecdo_ltc_params: { code: "", state: "s" } })).toThrow();
    expect(() => validateLoginParams({ tecdo_ltc_params: { code: "c", state: "" } })).toThrow();
    expect(() => validateLoginParams({ tecdo_ltc_params: { code: "c", state: "s" } })).not.toThrow();
  });

  it.todo(caseTitle("TC-AUTH-LTC-011", "P0", "return_url 白名单策略未确定"));
  it.todo(caseTitle("TC-AUTH-LTC-019", "P0", "真实中台取消授权回调需人工环境"));
});

describe("2026-08-10 / 存量账号迁移、幂等与数据安全契约", () => {
  conditionalIt(null)(caseTitle("TC-AUTH-LTC-022", "P0", "全新 EMAIL 用户创建新 uid"), () => {
    const store = new LtcAccountStore();
    const result = store.login(baseUser);
    expect(result.newUser).toBe(true);
    expect(result.account.uid).toBeGreaterThan(0);
    expect(store.count()).toBe(1);
  });

  conditionalIt(null)(caseTitle("TC-AUTH-LTC-023", "P0", "EMAIL 旧账号 uid 复用"), () => {
    const tables = emptyLegacyTables();
    tables.EMAIL.set("mail-sum", 123456);
    const uid = findLegacyUid(tables, "EMAIL", "mail-sum");
    const result = new LtcAccountStore().login(baseUser, uid);
    expect(result.account.uid).toBe(123456);
    expect(result.newUser).toBe(false);
  });

  conditionalIt(null)(caseTitle("TC-AUTH-LTC-024", "P0", "PHONE 旧账号 uid 复用"), () => {
    const tables = emptyLegacyTables();
    tables.PHONE.set("phone-sum", 223344);
    expect(findLegacyUid(tables, "PHONE", "phone-sum")).toBe(223344);
  });

  conditionalIt(null)(caseTitle("TC-AUTH-LTC-025", "P0", "GOOGLE 旧账号 uid 复用"), () => {
    const tables = emptyLegacyTables();
    tables.GOOGLE.set("google-sum", 334455);
    expect(findLegacyUid(tables, "GOOGLE", "google-sum")).toBe(334455);
  });

  conditionalIt(null)(caseTitle("TC-AUTH-LTC-027", "P0", "旧账号未命中时返回零并创建新用户"), () => {
    const tables = emptyLegacyTables();
    expect(findLegacyUid(tables, "EMAIL", "absent")).toBe(0);
    expect(new LtcAccountStore().login(baseUser, 0).newUser).toBe(true);
  });

  conditionalIt(null)(caseTitle("TC-AUTH-LTC-028", "P0", "同一 sub 重复登录保持 uid"), () => {
    const store = new LtcAccountStore();
    const first = store.login(baseUser);
    const second = store.login({ ...baseUser, nickname: "New Name", avatarUrl: "https://static.test.invalid/new.png" });
    expect(second.account.uid).toBe(first.account.uid);
    expect(second.account.nickname).toBe("New Name");
    expect(second.newUser).toBe(false);
    expect(store.count()).toBe(1);
  });

  conditionalIt(null)(caseTitle("TC-AUTH-LTC-029", "P0", "旧账号 uid 优先于游客 uid"), () => {
    expect(resolveParentUid(999000, 888111)).toBe(999000);
    expect(resolveParentUid(0, 888111)).toBe(888111);
    expect(resolveParentUid(0, 0)).toBe(0);
  });

  conditionalIt(null)(caseTitle("TC-AUTH-LTC-030", "P0", "重复首次登录只生成一条 sub 记录"), () => {
    const store = new LtcAccountStore();
    const first = store.login(baseUser);
    const second = store.login(baseUser);
    expect(second.account.uid).toBe(first.account.uid);
    expect(store.count()).toBe(1);
  });

  conditionalIt(null)(caseTitle("TC-AUTH-LTC-031", "P0", "统一用户信息字段保持一致"), () => {
    const account = new LtcAccountStore().login(baseUser).account;
    expect(account).toMatchObject({
      sub: baseUser.sub,
      nickname: baseUser.nickname,
      avatarUrl: baseUser.avatarUrl,
      username: baseUser.username,
      registerMethod: "EMAIL",
    });
  });

  conditionalIt(null)(caseTitle("TC-AUTH-LTC-032", "P0", "username AES-256-CBC 加密并生成 HMAC-MD5 checksum"), () => {
    const key = Buffer.from("0123456789abcdef0123456789abcdef");
    const iv = Buffer.from("0123456789abcdef");
    const encrypted = encryptUsername(baseUser.username, key, iv);
    expect(encrypted).not.toContain(baseUser.username);
    expect(decryptUsername(encrypted, key, iv)).toBe(baseUser.username);
    expect(usernameChecksum(baseUser.username, "test-hmac-secret")).toMatch(/^[a-f0-9]{32}$/);
  });

  conditionalIt(null)(caseTitle("TC-AUTH-LTC-033", "P1", "重复登录不覆盖 register_method"), () => {
    const store = new LtcAccountStore();
    store.login(baseUser);
    const result = store.login({ ...baseUser, registerMethod: "GOOGLE", nickname: "Changed" });
    expect(result.account.registerMethod).toBe("EMAIL");
    expect(result.account.nickname).toBe("Changed");
  });

  conditionalIt(null)(caseTitle("TC-AUTH-LTC-035", "P0", "日志敏感字段脱敏"), () => {
    const raw = "client_secret=secret access_token=token id_token=jwt code=auth-code";
    const redacted = redactSensitive(raw);
    expect(redacted).not.toContain("=secret");
    expect(redacted).not.toContain("=token");
    expect(redacted).not.toContain("=jwt");
    expect(redacted).not.toContain("=auth-code");
    expect(redacted.match(/\[REDACTED\]/g)).toHaveLength(4);
  });

  it.todo(caseTitle("TC-AUTH-LTC-026", "P0", "FEISHU 迁移预期与 PRD 冲突"));
  it.todo(caseTitle("TC-AUTH-LTC-040", "P1", "KYC 迁移方案未确定"));
});
