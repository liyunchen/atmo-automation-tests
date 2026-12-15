import { lstatSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { caseTitle } from "../../fixtures/helpers.ts";
import {
  criticalInstalledFiles,
  inspectMacTarget,
  inspectWindowsFile,
  readInstalledBuildInfo,
  readMachOArchitectures,
  readPeArchitecture,
  resolveReleaseTarget,
  validateReleaseTargetShape,
  sha256File,
  type BuildInfo,
  type PlatformFileMetadata,
  type ReleaseTarget,
} from "../../fixtures/release-artifact.ts";

const isL6 = (process.env.NAVOS_TEST_LAYER ?? "L1").toUpperCase() === "L6";
const describeRelease = isL6 ? describe : describe.skip;
const target = isL6 ? resolveReleaseTarget() : undefined;
const isMac = target?.platform === "darwin";
const installedTree = target?.mode === "installed-tree";
const describeInstalledTree = isL6 && installedTree ? describe : describe.skip;
const describeMacInstalledApp = isL6 && isMac && installedTree ? describe : describe.skip;

/**
 * 模块 21 发布物只读验收（L6）
 *
 * Windows：.exe 主程序 / NSIS 安装包（Authenticode、PE 架构、安装树完整性）。
 * macOS：  .app 已安装包 / .dmg|.pkg 安装包（codesign、Gatekeeper 公证、stapler、Mach-O 架构、Bundle 完整性）。
 * 两个平台共用 R-21-001~005 / 010 / 011 的语义，macOS 另有 R-21-006~008（公证与加固运行时）。
 * 全程只读：不启动应用、不挂载 dmg、不写注册表/Keychain/用户数据。
 */
describeRelease(`模块 21 发布物只读验收（L6 / ${isMac ? "macOS" : "Windows"}）`, () => {
  let metadata: PlatformFileMetadata;
  let sha256: string;

  beforeAll(async () => {
    if (!target) throw new Error("L6 发布目标未初始化");
    validateReleaseTargetShape(target);
    metadata = isMac ? inspectMacTarget(target) : inspectWindowsFile(target.path);
    sha256 = await sha256File(target.executable);
    console.log(
      `[模块21] platform=${target.platform} mode=${target.mode} version=${metadata.productVersion || metadata.fileVersion} ` +
        `signature=${metadata.signatureStatus} sha256=${sha256}`,
    );
  }, 120_000);

  it(caseTitle("R-21-001", "P0", "发布目标是普通文件且不是符号链接"), () => {
    expect(target).toBeDefined();
    const info = criticalTargetInfo(target as ReleaseTarget);
    expect(info.isFile).toBe(true);
    expect(info.isSymbolicLink).toBe(false);
    // Windows 主程序是完整 Electron exe（>1MB）；macOS .app 的 Contents/MacOS 可执行文件是启动器，体积小，
    // 实体在 Electron Framework / app.asar，由 R-21-010 校验，这里只防空文件/占位文件。
    expect(info.size, "发布目标不应是空文件或占位文件").toBeGreaterThan(isMac ? 10_000 : 1_000_000);
  });

  it(caseTitle("R-21-002", "P0", isMac ? "代码签名有效且发布者符合预期" : "Windows Authenticode 签名有效且发布者符合预期"), () => {
    expect(metadata.signatureStatus).toBe("Valid");
    expect(metadata.signerSubject.length, "签名证书主题不应为空").toBeGreaterThan(0);
    const expected = process.env.NAVOS_L6_EXPECTED_PUBLISHER?.trim();
    if (expected) expect(metadata.signerSubject.toLowerCase()).toContain(expected.toLowerCase());
  });

  it(caseTitle("R-21-003", "P0", "版本元数据完整且与发布预期一致"), () => {
    const version = metadata.productVersion || metadata.fileVersion;
    expect(version, "文件应包含三段式版本号").toMatch(/^\d+\.\d+\.\d+(?:\.\d+)?$/);
    if (!(isMac && target?.mode === "installer")) {
      expect(metadata.productName.toLowerCase()).toContain("navos");
    }
    const expected = process.env.NAVOS_L6_EXPECTED_VERSION?.trim();
    if (expected) expect(version).toMatch(new RegExp(`^${escapeRegex(expected)}(?:\\.|$)`));
  });

  it(caseTitle("R-21-004", "P0", "发布物 SHA-256 可复现且符合预期哈希"), () => {
    expect(sha256).toMatch(/^[a-f0-9]{64}$/);
    const expected = process.env.NAVOS_L6_EXPECTED_SHA256?.trim().toLowerCase();
    if (expected) expect(sha256).toBe(expected);
  });

  if (target && !isMac && target.path.toLowerCase().endsWith(".exe")) {
    it(caseTitle("R-21-005", "P0", "EXE 的 PE 架构受支持且符合发布预期"), () => {
      const architecture = readPeArchitecture(target.path);
      expect(["x64", "x86", "arm64"]).toContain(architecture);
      const expected = process.env.NAVOS_L6_EXPECTED_ARCH?.trim().toLowerCase();
      if (expected) expect(architecture).toBe(expected);
    });
  }

  describeMacInstalledApp("macOS 公证与加固运行时", () => {
    it(caseTitle("R-21-005", "P0", "Mach-O 架构受支持且符合发布预期"), () => {
      const archs = readMachOArchitectures((target as ReleaseTarget).executable);
      expect(archs.length).toBeGreaterThan(0);
      const expected = process.env.NAVOS_L6_EXPECTED_ARCH?.trim().toLowerCase();
      if (expected === "universal") {
        expect(archs).toEqual(expect.arrayContaining(["x64", "arm64"]));
      } else if (expected) {
        expect(archs).toContain(expected);
      }
    });

    it(caseTitle("R-21-006", "P0", "Gatekeeper 评估通过且来源为已公证的 Developer ID"), () => {
      expect(metadata.gatekeeperAccepted, `spctl 未通过：source=${metadata.gatekeeperSource}`).toBe(true);
      expect(metadata.gatekeeperSource).toMatch(/Notarized Developer ID/i);
      const team = process.env.NAVOS_L6_EXPECTED_TEAM_ID?.trim();
      if (team) expect(metadata.teamId).toBe(team);
    });

    it(caseTitle("R-21-007", "P0", "公证票据已 staple（离线首次启动不依赖联网校验）"), () => {
      expect(metadata.stapled).toBe(true);
    });

    it(caseTitle("R-21-008", "P1", "启用加固运行时且 Bundle ID 符合预期"), () => {
      expect(metadata.hardenedRuntime, "codesign flags 应包含 runtime").toBe(true);
      const expectedBundle = process.env.NAVOS_L6_EXPECTED_BUNDLE_ID?.trim() || "ai.navos.desktop";
      expect(metadata.bundleId).toBe(expectedBundle);
      expect(metadata.minSystemVersion, "应声明 LSMinimumSystemVersion").toMatch(/^\d+(?:\.\d+)*$/);
    });
  });

  describeInstalledTree("已安装目录完整性", () => {
    let build: BuildInfo;

    beforeAll(() => {
      build = readInstalledBuildInfo(target as ReleaseTarget);
    });

    it(caseTitle("R-21-010", "P0", isMac ? "Electron 与 Navos Gateway 关键文件完整且非空（.app Bundle）" : "Electron 与 Navos Gateway 关键文件完整且非空"), () => {
      for (const file of criticalInstalledFiles(target as ReleaseTarget)) {
        expect(file.exists, `${file.relativePath} 应存在`).toBe(true);
        expect(file.isFile, `${file.relativePath} 应为普通文件`).toBe(true);
        expect(file.size, `${file.relativePath} 不应为空`).toBeGreaterThan(0);
      }
    });

    it(caseTitle("R-21-011", "P0", "build-info 与安装包版本、构建号及 Git 提交一致"), () => {
      expect(build.productVersion).toMatch(/^\d+\.\d+\.\d+$/);
      expect(metadata.productVersion).toMatch(
        new RegExp(`^${escapeRegex(build.productVersion)}(?:\\.|$)`),
      );
      expect(build.buildVersion).toMatch(/^\d{4}\.\d{1,2}\.\d{1,2}\.\d+$/);
      expect(build.buildNumber).toBeGreaterThan(0);
      expect(build.gitCommit).toMatch(/^[a-f0-9]{40}$/i);
      expect(["cn", "global"]).toContain(build.region.toLowerCase());
      expect(Number.isNaN(Date.parse(build.buildTime))).toBe(false);
    });
  });
});

function criticalTargetInfo(value: ReleaseTarget) {
  const stat = lstatSync(value.executable);
  return { isFile: stat.isFile(), isSymbolicLink: stat.isSymbolicLink(), size: stat.size };
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
