/**
 * Google / Meta / TikTok OAuth 桩
 *
 * 真实接入：
 *   - 推荐用 mitmproxy 或 WireMock 起一个本地 mock authorize endpoint，
 *     把客户端默认浏览器指向该地址，模拟同意 / 取消 / state 篡改 / PKCE 校验失败。
 *   - 或客户端开 `--testHook` 启动参数，让 OAuth 重定向走 127.0.0.1。
 */

export type OAuthProvider = "google" | "meta" | "tiktok";

export interface MockOAuthSession {
  provider: OAuthProvider;
  sub: string;
  email?: string;
  scopes: string[];
  /** state 校验：默认与 client 发出的一致；用于构造 TC-AUTH-004。 */
  tamperState?: boolean;
  /** PKCE：默认正确。设为 true 时返回错误的 code_verifier，用于 TC-AUTH-005。 */
  invalidPkce?: boolean;
  /** 用户在同意页点击「取消」。用于 TC-AUTH-006 / TC-CN-006-cancel。 */
  cancelled?: boolean;
}

export interface MockOAuthAuthorizeResult {
  redirectUrl: string;
  /** 业务侧观察到的鉴权结果：success / state_mismatch / pkce_failed / cancelled。 */
  outcome: "success" | "state_mismatch" | "pkce_failed" | "cancelled";
}

/**
 * 模拟点击同意页 → 返回客户端 deep link。
 * 真实实现需要 mock 服务给到一个可控 redirect URL。
 */
export async function performMockAuthorize(
  session: MockOAuthSession,
): Promise<MockOAuthAuthorizeResult> {
  if (session.cancelled) {
    return { redirectUrl: "navos://oauth/cancelled", outcome: "cancelled" };
  }
  if (session.tamperState) {
    return { redirectUrl: "navos://oauth/error?reason=state_mismatch", outcome: "state_mismatch" };
  }
  if (session.invalidPkce) {
    return { redirectUrl: "navos://oauth/error?reason=pkce_failed", outcome: "pkce_failed" };
  }
  const params = new URLSearchParams({
    provider: session.provider,
    sub: session.sub,
    email: session.email ?? "",
    scopes: session.scopes.join(","),
  });
  return {
    redirectUrl: `navos://oauth/callback?${params.toString()}`,
    outcome: "success",
  };
}

/**
 * Connector 平台撤销授权：客户端下次调用 connector API 应收到 ACCOUNT_UNAVAILABLE / AUTH_REQUIRED。
 * 真实接入：调用后端 `/api/test/connector/revoke` 桩。
 *
 * 同时维护一个内存里的 connector 状态表，给 spec 断言用：
 *   - revoke 之后，connector 状态变成 "invalid"。
 */
const _revokedConnectors = new Map<string, "invalid">();

export function makeConnectorKey(provider: OAuthProvider, accountId: string): string {
  return `${provider}:${accountId}`;
}

export function getMockConnectorRevocationStatus(
  provider: OAuthProvider,
  accountId: string,
): "valid" | "invalid" {
  return _revokedConnectors.get(makeConnectorKey(provider, accountId)) ?? "valid";
}

export async function revokeMockConnector(provider: OAuthProvider, accountId: string): Promise<void> {
  _revokedConnectors.set(makeConnectorKey(provider, accountId), "invalid");
}

export function resetMockConnectors(): void {
  _revokedConnectors.clear();
}
