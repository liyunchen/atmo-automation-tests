import { afterAll, afterEach, beforeEach, expect, it, vi } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createAuthProvider,
  coversLoginFlow,
} from "../fixtures/auth-provider.ts";

const root = fileURLToPath(new URL("../", import.meta.url));
const temp = mkdtempSync(join(tmpdir(), "navos-profile-test-"));
const originalPlatform = process.platform;
const platform = (value: string) =>
  Object.defineProperty(process, "platform", { value });
afterEach(() => {
  platform(originalPlatform);
  vi.unstubAllEnvs();
  vi.useRealTimers();
});
afterAll(() => rmSync(temp, { recursive: true, force: true }));
beforeEach(() => {
  vi.stubEnv("NAVOS_E2E_AUTH_MODE", "reuse-profile");
  vi.stubEnv("NAVOS_APP_USER_DATA_TEMPLATE", join(temp, "missing"));
  vi.stubEnv("NAVOS_E2E_REAL_PROFILE", "1");
});

function preflight(real?: string, template?: string, host = "darwin") {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !/^NAVOS_/.test(k)),
  );
  Object.assign(env, {
    NAVOS_L5_TARGET: "desktop",
    NAVOS_APP_EXECUTABLE: join(root, "package.json"),
    NAVOS_FIXED_MODEL: "default-cn",
    NAVOS_E2E_AUTH_MODE: "reuse-profile",
  });
  if (real !== undefined) env.NAVOS_E2E_REAL_PROFILE = real;
  if (template !== undefined) env.NAVOS_APP_USER_DATA_TEMPLATE = template;
  const source = `Object.defineProperty(process, "platform", {value:${JSON.stringify(host)}});process.argv=[process.execPath,"preflight.mjs","L5"];await import(${JSON.stringify(new URL("../scripts/框架/preflight.mjs", import.meta.url).href)});`;
  return spawnSync(process.execPath, ["--input-type=module", "-e", source], {
    cwd: root,
    env,
    encoding: "utf8",
  });
}

it.each([undefined, "", "missing"])(
  "真实 Mac profile 不依赖未使用的模板 %s",
  (template) => {
    const result = preflight("1", template && join(temp, template));
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("[preflight:L5] PASS");
    platform("darwin");
    vi.stubEnv(
      "NAVOS_APP_USER_DATA_TEMPLATE",
      template ? join(temp, template) : "",
    );
    expect(() => createAuthProvider().preflight()).not.toThrow();
    expect(coversLoginFlow("reuse-profile")).toBe(false);
  },
);

it.each([undefined, "0", "true", ""])(
  "隔离模式仍要求模板，REAL_PROFILE=%s",
  (real) => {
    expect(preflight(real).status).toBe(2);
    platform("darwin");
    vi.stubEnv("NAVOS_E2E_REAL_PROFILE", real || "");
    expect(() => createAuthProvider().preflight()).toThrow(/路径不存在/);
  },
);

it("隔离模式接受存在的模板", () => {
  const template = join(temp, "template");
  mkdirSync(template, { recursive: true });
  expect(preflight("0", template).status).toBe(0);
  platform("darwin");
  vi.stubEnv("NAVOS_E2E_REAL_PROFILE", "0");
  vi.stubEnv("NAVOS_APP_USER_DATA_TEMPLATE", template);
  expect(() => createAuthProvider().preflight()).not.toThrow();
});

it("Windows 复用模板保留原预检边界", () => {
  expect(preflight("1", join(temp, "missing"), "win32").status).toBe(2);
  platform("win32");
  expect(() => createAuthProvider().preflight()).toThrow(/路径不存在/);
});

it("真实 Mac profile 启动后仍检查已登录标识", async () => {
  platform("darwin");
  const auth = createAuthProvider();
  const evaluate = vi.fn().mockResolvedValue("has-token");
  await auth.assertLoggedIn({ evaluate } as any);
  expect(evaluate).toHaveBeenCalledOnce();
});

it("未登录的真实 Mac profile 仍失败，不能绕过登录断言", async () => {
  platform("darwin");
  vi.useFakeTimers();
  const checked = expect(
    createAuthProvider().assertLoggedIn({
      evaluate: vi.fn().mockResolvedValue("no-token"),
    } as any),
  ).rejects.toThrow(/登录态未建立/);
  await vi.advanceTimersByTimeAsync(60_500);
  await checked;
});
