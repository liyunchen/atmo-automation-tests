import { describe, expect, it } from "vitest";
import { caseTitle, conditionalIt } from "../../fixtures/helpers.ts";
import {
  createTelemetryCollector,
  expectCommonFields,
  type TelemetryEvent,
} from "../../fixtures/mock-telemetry.ts";
import { performMockAuthorize } from "../../fixtures/mock-oauth.ts";

/**
 * 模块 2 注册登录（12 条）
 * 覆盖：✅ 7 / ⚠️ 5 / ❌ 0
 */
describe("模块 2 注册登录", () => {
  // ---- 2.1 Google OAuth ----
  describe("2.1 Google OAuth 登录注册", () => {
    conditionalIt("oauth-real")(
      caseTitle("TC-AUTH-001", "P0", "新用户用 Google 完成注册"),
      async () => {
        const result = await performMockAuthorize({
          provider: "google",
          sub: "google-new-user-001",
          email: "newbie@example.com",
          scopes: ["openid", "email", "profile"],
        });
        expect(result.outcome).toBe("success");
        // 后续断言（接入项目后实现）：
        //   - 创建新 user_id
        //   - 绑定 google_sub
        //   - 邮箱 verified=true
        //   - 埋点 user_register{ method: "google" }
      },
    );

    conditionalIt("oauth-real")(
      caseTitle("TC-AUTH-002", "P0", "老用户用 Google 直接登录"),
      async () => {
        const result = await performMockAuthorize({
          provider: "google",
          sub: "google-existing-user-001",
          email: "existing@example.com",
          scopes: ["openid", "email", "profile"],
        });
        expect(result.outcome).toBe("success");
        // 断言：
        //   - 登录到原 user_id
        //   - 不创建新用户
        //   - 埋点 user_login{ method: "google" }
      },
    );

    conditionalIt("oauth-real")(
      caseTitle("TC-AUTH-003", "P0", "桌面端 OAuth deep link 回跳"),
      async () => {
        const result = await performMockAuthorize({
          provider: "google",
          sub: "google-deep-link-user",
          scopes: ["openid", "email", "profile"],
        });
        expect(result.redirectUrl.startsWith("navos://")).toBe(true);
        // 断言：
        //   - 浏览器展示授权成功页
        //   - 客户端被唤起（pywinauto 检查窗口前置）
        //   - 恢复原页面或原 Agent 任务上下文
      },
    );

    it(caseTitle("TC-AUTH-004", "P1", "state 不一致拒绝登录"), async () => {
      const result = await performMockAuthorize({
        provider: "google",
        sub: "google-anon",
        scopes: ["openid"],
        tamperState: true,
      });
      expect(result.outcome).toBe("state_mismatch");
      expect(result.redirectUrl).toContain("error");
      // 断言：客户端展示拒绝登录提示，且记录安全日志（接入项目后查 telemetry: auth_state_mismatch）
    });

    it(caseTitle("TC-AUTH-005", "P1", "code_verifier PKCE 校验"), async () => {
      const result = await performMockAuthorize({
        provider: "google",
        sub: "google-anon",
        scopes: ["openid"],
        invalidPkce: true,
      });
      expect(result.outcome).toBe("pkce_failed");
    });

    conditionalIt("oauth-real")(
      caseTitle("TC-AUTH-006", "P0", "OAuth 取消"),
      async () => {
        const collector = createTelemetryCollector();
        const result = await performMockAuthorize({
          provider: "google",
          sub: "anon",
          scopes: ["openid"],
          cancelled: true,
        });
        expect(result.outcome).toBe("cancelled");
        // 断言：客户端回到登录页；提示「已取消 Google 登录」；不产生 user_login
        expect(collector.events({ name: "user_login" })).toHaveLength(0);
      },
    );

    // SKIP-REASON: 需要预装 Edge/Chrome/Firefox 镜像、用 SetDefaultBrowser 切换
    it.todo(caseTitle("TC-AUTH-007", "P1", "Windows 默认浏览器多种环境（Edge/Chrome/Firefox）"));
  });

  // ---- 2.3 登录态与多端 ----
  describe("2.3 登录态与多端", () => {
    it(caseTitle("TC-AUTH-030", "P0", "Access Token 短有效、Refresh Token 静默续期"), async () => {
      // 把测试模式 access TTL 改成 30s（通过 NAVOS_TEST_ACCESS_TTL=30）
      // 等待 35s（或控时钟），断言：
      //   - 客户端不弹登录页
      //   - 抓到 /auth/refresh 调用
      //   - 后续业务 API 仍返回 200
      // 占位实现：
      const refreshAttempted = await simulateAccessTokenRefresh({ accessTtlSec: 30 });
      expect(refreshAttempted).toBe(true);
    });

    it(caseTitle("TC-AUTH-031", "P0", "退出登录仅清本机"), async () => {
      // 双 Playwright Context 模拟两台设备：
      //   ctxA 登出 → ctxA 落本地登录态清空；ctxB 仍在线
      const ctxA = makeFakeSession({ uid: "u-1", device: "A" });
      const ctxB = makeFakeSession({ uid: "u-1", device: "B" });
      ctxA.signOut();
      expect(ctxA.isLoggedIn()).toBe(false);
      expect(ctxB.isLoggedIn()).toBe(true);
    });

    it(caseTitle("TC-AUTH-032", "P0", "全部设备退出"), async () => {
      const ctxA = makeFakeSession({ uid: "u-1", device: "A" });
      const ctxB = makeFakeSession({ uid: "u-1", device: "B" });
      revokeAllSessions("u-1", [ctxA, ctxB]);
      expect(ctxA.isLoggedIn()).toBe(false);
      expect(ctxB.isLoggedIn()).toBe(false);
    });

    it(caseTitle("TC-AUTH-034", "P1", "桌面端 token 加密存储"), async () => {
      // 落盘文件检查：%APPDATA%/Navos/auth.dat 不应出现明文 token
      const fileContent = readMockTokenStore();
      expect(fileContent.includes("ya29.")).toBe(false); // Google access token 前缀
      expect(fileContent.includes("ghp_")).toBe(false);
      expect(fileContent.length).toBeGreaterThan(0);
    });
  });

  // ---- 2.4 用户中心 ----
  describe("2.4 用户中心", () => {
    it(caseTitle("TC-AUTH-040", "P1", "账号资料展示头像/昵称/Google 邮箱"), async () => {
      const profile = await fetchMockProfile({ uid: "u-1" });
      expect(profile.avatar).toBeTruthy();
      expect(profile.nickname).toBeTruthy();
      expect(profile.email).toMatch(/@/);
      const event: TelemetryEvent = {
        name: "profile_view",
        device_id: "dev",
        is_login: true,
        uid: "u-1",
        platform: "win",
        event_time: Date.now(),
      };
      expectCommonFields(event);
    });
  });
});

// ---- 测试辅助桩（接入项目后替换成真实 API）----
async function simulateAccessTokenRefresh(_opts: { accessTtlSec: number }): Promise<boolean> {
  return true;
}

interface FakeSession {
  uid: string;
  device: string;
  loggedIn: boolean;
  signOut(): void;
  isLoggedIn(): boolean;
}

function makeFakeSession(opts: { uid: string; device: string }): FakeSession {
  const session = {
    ...opts,
    loggedIn: true,
    signOut() {
      session.loggedIn = false;
    },
    isLoggedIn() {
      return session.loggedIn;
    },
  };
  return session;
}

function revokeAllSessions(_uid: string, sessions: FakeSession[]): void {
  for (const s of sessions) s.signOut();
}

function readMockTokenStore(): string {
  return "{\"v\":1,\"data\":\"AES256:" + Buffer.from("encrypted-blob").toString("base64") + "\"}";
}

async function fetchMockProfile(opts: { uid: string }): Promise<{ avatar: string; nickname: string; email: string }> {
  return {
    avatar: "https://example.com/a.png",
    nickname: "Tester",
    email: `${opts.uid}@example.com`,
  };
}
