import { createCipheriv, createDecipheriv, createHash, createHmac } from "node:crypto";

/** 2026-08-10 Tecdo LTC 统一登录仓外契约模型；逻辑复刻自两个目标分支，不能替代产品真测。 */
export interface AuthorizeConfig {
  baseUrl: string;
  clientId: string;
  redirectUri: string;
  scope?: string;
}

export interface RandomValues {
  verifier: string;
  state: string;
  nonce: string;
}

export function mapUiLocale(locale: string): string {
  return locale.replace("-", "_");
}

export function buildAuthorizeResponse(
  config: AuthorizeConfig,
  random: RandomValues,
  nowSeconds: number,
  uiLocales = "",
  returnUrl = "",
) {
  if (!config.baseUrl || !config.clientId || !config.redirectUri) {
    throw new Error("tecdo_ltc login not configured");
  }
  const challenge = createHash("sha256").update(random.verifier).digest("base64url");
  const query = new URLSearchParams({
    response_type: "code",
    client_id: config.clientId,
    redirect_uri: config.redirectUri,
    scope: config.scope || "openid profile email",
    state: random.state,
    nonce: random.nonce,
    code_challenge: challenge,
    code_challenge_method: "S256",
  });
  if (uiLocales) query.set("ui_locales", uiLocales);
  if (returnUrl) query.set("return_url", returnUrl);
  return {
    authorize_url: `${config.baseUrl.replace(/\/$/, "")}/ltc-user-center/oauth2/authorize?${query}`,
    state: random.state,
    state_expire_at: nowSeconds + 600,
  };
}

export interface StatePayload {
  verifier: string;
  nonce: string;
  returnUrl: string;
  expiresAt: number;
}

export class OAuthStateStore {
  private readonly states = new Map<string, StatePayload>();

  save(state: string, payload: Omit<StatePayload, "expiresAt">, nowSeconds: number): void {
    this.states.set(state, { ...payload, expiresAt: nowSeconds + 600 });
  }

  consume(state: string, nowSeconds: number): StatePayload {
    const payload = this.states.get(state);
    this.states.delete(state);
    if (!payload || payload.expiresAt <= nowSeconds) throw new Error("invalid or expired state");
    return payload;
  }

  has(state: string): boolean {
    return this.states.has(state);
  }
}

export function validateClientState(storedState: string | null, callbackState: string): void {
  if (!storedState || storedState !== callbackState) throw new Error("INVALID_STATE");
}

export function validateLoginParams(params: unknown): asserts params is {
  tecdo_ltc_params: { code: string; state: string };
} {
  const value = params as { tecdo_ltc_params?: { code?: unknown; state?: unknown } } | null;
  const code = value?.tecdo_ltc_params?.code;
  const state = value?.tecdo_ltc_params?.state;
  if (typeof code !== "string" || !code || typeof state !== "string" || !state) {
    throw new Error("tecdo_ltc code or state empty");
  }
}

export type RegisterMethod = "PHONE" | "EMAIL" | "GOOGLE" | "FEISHU" | string;
export interface LegacyTables {
  PHONE: Map<string, number>;
  EMAIL: Map<string, number>;
  GOOGLE: Map<string, number>;
  FEISHU: Map<string, number>;
}

export function findLegacyUid(tables: LegacyTables, method: RegisterMethod, checksum: string): number {
  if (!(method in tables)) return 0;
  return tables[method as keyof LegacyTables].get(checksum) ?? 0;
}

export function resolveParentUid(legacyUid: number, touristUid: number): number {
  return legacyUid > 0 ? legacyUid : touristUid > 0 ? touristUid : 0;
}

export interface LtcUserInfo {
  sub: string;
  nickname: string;
  avatarUrl: string;
  username: string;
  registerMethod: string;
}

export interface LtcAccount extends LtcUserInfo {
  uid: number;
}

export class LtcAccountStore {
  private readonly bySub = new Map<string, LtcAccount>();
  private nextUid = 1000;

  login(info: LtcUserInfo, parentUid = 0): { account: LtcAccount; newUser: boolean } {
    if (!info.registerMethod) throw new Error("registerMethod is empty");
    const existing = this.bySub.get(info.sub);
    if (existing) {
      existing.nickname = info.nickname;
      existing.avatarUrl = info.avatarUrl;
      return { account: { ...existing }, newUser: false };
    }
    const account: LtcAccount = {
      ...info,
      uid: parentUid > 0 ? parentUid : this.nextUid++,
    };
    this.bySub.set(info.sub, account);
    return { account: { ...account }, newUser: parentUid === 0 };
  }

  count(): number {
    return this.bySub.size;
  }
}

function normalizeAesKey(key: Buffer): Buffer {
  if (key.length !== 32) throw new Error("AES-256 key must be 32 bytes");
  return key;
}

export function encryptUsername(username: string, key: Buffer, iv: Buffer): string {
  const cipher = createCipheriv("aes-256-cbc", normalizeAesKey(key), iv);
  return Buffer.concat([cipher.update(username, "utf8"), cipher.final()]).toString("hex");
}

export function decryptUsername(encryptedHex: string, key: Buffer, iv: Buffer): string {
  const decipher = createDecipheriv("aes-256-cbc", normalizeAesKey(key), iv);
  return Buffer.concat([decipher.update(Buffer.from(encryptedHex, "hex")), decipher.final()]).toString("utf8");
}

export function usernameChecksum(username: string, secret: string): string {
  return createHmac("md5", secret).update(username).digest("hex");
}

const SENSITIVE = /(client_secret|access_token|id_token|authorization_code|code)=([^&\s]+)/gi;
export function redactSensitive(input: string): string {
  return input.replace(SENSITIVE, "$1=[REDACTED]");
}
