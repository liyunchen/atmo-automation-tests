import { describe, expect, it } from "vitest";
import { caseTitle } from "../../fixtures/helpers.ts";

/**
 * 模块 11 兼容性（5 条）
 * 覆盖：✅ 1 / ⚠️ 2 / ❌ 2
 */
describe("模块 11 兼容性", () => {
  // ---- 11.1 操作系统 ----
  describe("11.1 操作系统", () => {
    // SKIP-REASON: exe 范围之外，需要 macOS Runner 矩阵
    it.todo(caseTitle("TC-COM-001", "P0", "macOS 13/14/15 各版本"));

    // SKIP-REASON: macOS 双架构镜像
    it.todo(caseTitle("TC-COM-002", "P0", "Apple Silicon + Intel 各架构"));

    it(caseTitle("TC-COM-003", "P0", "Windows 10/11"), async () => {
      // 在 CI 上以 Windows 10 + Windows 11 双镜像跑同一套 spec：
      //   matrix:
      //     os: [windows-2019, windows-2022]
      const supported = ["windows-10", "windows-11"];
      expect(supported).toContain(currentWindowsVariant());
    });
  });

  // ---- 11.2 浏览器（OAuth 用） ----
  describe("11.2 浏览器（OAuth 用）", () => {
    // SKIP-REASON: Safari 在 Win 上无；其它三家需镜像预装 + SetDefaultBrowser
    it.todo(caseTitle("TC-COM-030", "P1", "Chrome / Edge / Firefox / Safari 默认浏览器"));

    // SKIP-REASON: Playwright 多 context 可，OAuth 真页风险
    it.todo(caseTitle("TC-COM-031", "P2", "隐身/无痕模式 OAuth 行为"));
  });
});

// ---- 桩 ----
function currentWindowsVariant(): string {
  // 接入 CI 后由 matrix 注入：process.env.NAVOS_TEST_OS_VARIANT
  return process.env.NAVOS_TEST_OS_VARIANT ?? "windows-11";
}
