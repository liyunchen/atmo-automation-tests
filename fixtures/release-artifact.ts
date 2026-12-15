import { createHash } from "node:crypto";
import {
  closeSync,
  createReadStream,
  existsSync,
  lstatSync,
  openSync,
  readFileSync,
  readSync,
  statSync,
} from "node:fs";
import { spawnSync } from "node:child_process";
import { platform as osPlatform } from "node:os";
import { basename, dirname, extname, join, resolve } from "node:path";

export type L6ReadOnlyMode = "installed-tree" | "installer";

export type ReleasePlatform = "win32" | "darwin";

export interface ReleaseTarget {
  mode: L6ReadOnlyMode;
  platform: ReleasePlatform;
  /** 用户配置的目标：Windows=.exe；macOS installed-tree=.app 目录，installer=.dmg/.pkg 文件 */
  path: string;
  /** 已安装目录根：Windows=exe 所在目录；macOS=.app 目录本身 */
  root: string;
  /** 被哈希/被检查架构的真实可执行文件：Windows=path；macOS .app=Contents/MacOS/<CFBundleExecutable>；installer=path */
  executable: string;
  /** build-info.json 等资源所在目录：Windows=<root>/resources；macOS=<app>/Contents/Resources；installer 为空串 */
  resourcesDir: string;
}

export interface WindowsFileMetadata {
  fileVersion: string;
  productVersion: string;
  productName: string;
  companyName: string;
  signatureStatus: string;
  signerSubject: string;
  /** 以下为 macOS 专属字段，Windows 下为 undefined */
  bundleId?: string;
  teamId?: string;
  hardenedRuntime?: boolean;
  gatekeeperAccepted?: boolean;
  gatekeeperSource?: string;
  stapled?: boolean;
  minSystemVersion?: string;
}

/** 平台无关的元数据别名；mac 下 signatureStatus="Valid" 表示 codesign --verify --deep --strict 通过 */
export type PlatformFileMetadata = WindowsFileMetadata;

export interface BuildInfo {
  productVersion: string;
  buildVersion: string;
  buildTime: string;
  buildNumber: number;
  gitCommit: string;
  region: string;
}

function requireL6Layer(): void {
  const layer = (process.env.NAVOS_TEST_LAYER ?? "L1").toUpperCase();
  if (layer !== "L6") throw new Error(`发布物检查仅允许在 L6 执行，当前层级为 ${layer}`);
}

function runTool(command: string, args: string[]): { status: number; stdout: string; stderr: string } {
  const result = spawnSync(command, args, { encoding: "utf8", maxBuffer: 4 * 1024 * 1024 });
  return { status: result.status ?? 1, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

function readPlist(appPath: string): Record<string, unknown> {
  const plist = join(appPath, "Contents", "Info.plist");
  const result = runTool("plutil", ["-convert", "json", "-o", "-", plist]);
  if (result.status !== 0) throw new Error(`读取 Info.plist 失败：${result.stderr.trim()}`);
  return JSON.parse(result.stdout) as Record<string, unknown>;
}

export function resolveReleaseTarget(): ReleaseTarget {
  requireL6Layer();
  const mode = (process.env.NAVOS_L6_MODE ?? "").trim().toLowerCase();
  if (mode !== "installed-tree" && mode !== "installer") {
    throw new Error("NAVOS_L6_MODE 必须为 installed-tree 或 installer");
  }
  const raw = mode === "installed-tree"
    ? process.env.NAVOS_APP_EXECUTABLE
    : process.env.NAVOS_INSTALLER_PATH;
  const path = resolve(raw?.trim() ?? "");
  const platform = osPlatform() === "darwin" ? "darwin" : "win32";
  if (platform === "win32") {
    return { mode, platform, path, root: dirname(path), executable: path, resourcesDir: join(dirname(path), "resources") };
  }
  if (mode === "installer") {
    return { mode, platform, path, root: dirname(path), executable: path, resourcesDir: "" };
  }
  const info = readPlist(path);
  const exeName = String(info.CFBundleExecutable ?? "");
  if (!exeName) throw new Error("Info.plist 缺少 CFBundleExecutable");
  return {
    mode,
    platform,
    path,
    root: path,
    executable: join(path, "Contents", "MacOS", exeName),
    resourcesDir: join(path, "Contents", "Resources"),
  };
}

export function inspectWindowsFile(path: string): WindowsFileMetadata {
  if (process.platform !== "win32") throw new Error("L6 Windows 发布物检查只能在 Windows 执行");
  const script = String.raw`
$ErrorActionPreference = 'Stop'
$p = $env:NAVOS_L6_INSPECT_PATH
$i = Get-Item -LiteralPath $p
$s = Get-AuthenticodeSignature -LiteralPath $p
[pscustomobject]@{
  fileVersion = [string]$i.VersionInfo.FileVersion
  productVersion = [string]$i.VersionInfo.ProductVersion
  productName = [string]$i.VersionInfo.ProductName
  companyName = [string]$i.VersionInfo.CompanyName
  signatureStatus = [string]$s.Status
  signerSubject = [string]$s.SignerCertificate.Subject
} | ConvertTo-Json -Compress
`;
  const result = spawnSync(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-Command", script],
    {
      encoding: "utf8",
      env: { ...process.env, NAVOS_L6_INSPECT_PATH: path },
      windowsHide: true,
      maxBuffer: 1024 * 1024,
    },
  );
  if (result.status !== 0) {
    throw new Error(`读取 Windows 签名/版本失败：${(result.stderr || result.stdout).trim()}`);
  }
  return JSON.parse(result.stdout.trim()) as WindowsFileMetadata;
}

/**
 * macOS 发布物只读检查：只调用 codesign / spctl / stapler / lipo / plutil / pkgutil 的校验类子命令，
 * 不启动应用、不挂载 dmg、不写任何文件。
 */
export function inspectMacTarget(target: ReleaseTarget): PlatformFileMetadata {
  if (osPlatform() !== "darwin") throw new Error("L6 macOS 发布物检查只能在 macOS 执行");
  const path = target.path;
  const extension = extname(path).toLowerCase();

  if (extension === ".pkg") {
    const check = runTool("pkgutil", ["--check-signature", path]);
    const signer = /^\s*1\.\s*(.+)$/m.exec(check.stdout)?.[1]?.trim() ?? "";
    const version = /(\d+\.\d+\.\d+)/.exec(basename(path))?.[1] ?? "";
    return {
      fileVersion: version,
      productVersion: version,
      productName: basename(path),
      companyName: "",
      signatureStatus: check.status === 0 && /signed by a developer certificate/i.test(check.stdout) ? "Valid" : `Invalid: ${check.stdout.trim().slice(0, 200)}`,
      signerSubject: signer,
    };
  }

  const verify = runTool("codesign", ["--verify", "--deep", "--strict", path]);
  const detail = runTool("codesign", ["-dvv", path]); // codesign 把详情写到 stderr
  const text = detail.stderr + detail.stdout;
  const authority = /^Authority=(.+)$/m.exec(text)?.[1]?.trim() ?? "";
  const teamId = /^TeamIdentifier=(.+)$/m.exec(text)?.[1]?.trim() ?? "";
  const identifier = /^Identifier=(.+)$/m.exec(text)?.[1]?.trim() ?? "";
  const hardenedRuntime = /flags=0x[0-9a-f]+\([^)]*runtime[^)]*\)/i.test(text);
  const spctlArgs = extension === ".app"
    ? ["-a", "-vv", path]
    : ["-a", "-t", "open", "--context", "context:primary-signature", "-vv", path];
  const spctl = runTool("spctl", spctlArgs);
  const spctlText = spctl.stderr + spctl.stdout;
  const stapler = runTool("xcrun", ["stapler", "validate", path]);

  let productVersion = "";
  let productName = basename(path);
  let minSystemVersion: string | undefined;
  if (extension === ".app") {
    const info = readPlist(path);
    productVersion = String(info.CFBundleShortVersionString ?? "");
    productName = String(info.CFBundleDisplayName ?? info.CFBundleName ?? "");
    minSystemVersion = info.LSMinimumSystemVersion === undefined ? undefined : String(info.LSMinimumSystemVersion);
  } else {
    productVersion = /(\d+\.\d+\.\d+)/.exec(basename(path))?.[1] ?? ""; // dmg 无法只读取 plist，退化为文件名版本
  }

  return {
    fileVersion: productVersion,
    productVersion,
    productName,
    companyName: teamId,
    signatureStatus: verify.status === 0 ? "Valid" : `Invalid: ${(verify.stderr || verify.stdout).trim().slice(0, 200)}`,
    signerSubject: authority,
    bundleId: identifier,
    teamId,
    hardenedRuntime,
    gatekeeperAccepted: spctl.status === 0 && /accepted/.test(spctlText),
    gatekeeperSource: /^source=(.+)$/m.exec(spctlText)?.[1]?.trim() ?? "",
    stapled: stapler.status === 0,
    minSystemVersion,
  };
}

/** 读取 Mach-O 架构（lipo -archs），统一成 x64 / arm64 / x86；通用二进制返回多个 */
export function readMachOArchitectures(executable: string): Array<"x64" | "x86" | "arm64"> {
  const result = runTool("lipo", ["-archs", executable]);
  if (result.status !== 0) throw new Error(`lipo 读取架构失败：${result.stderr.trim()}`);
  const map: Record<string, "x64" | "x86" | "arm64"> = { x86_64: "x64", i386: "x86", arm64: "arm64", arm64e: "arm64" };
  return result.stdout.trim().split(/\s+/).filter(Boolean).map((arch) => {
    const mapped = map[arch];
    if (!mapped) throw new Error(`不支持的 Mach-O 架构：${arch}`);
    return mapped;
  });
}

export async function sha256File(path: string): Promise<string> {
  const hash = createHash("sha256");
  await new Promise<void>((resolvePromise, reject) => {
    const input = createReadStream(path);
    input.on("data", (chunk) => hash.update(chunk));
    input.on("error", reject);
    input.on("end", resolvePromise);
  });
  return hash.digest("hex");
}

export function readInstalledBuildInfo(target: ReleaseTarget | string): BuildInfo {
  // 兼容旧签名（传 Windows 安装根目录字符串）
  const resourcesDir = typeof target === "string" ? join(target, "resources") : target.resourcesDir;
  const path = join(resourcesDir, "build-info.json");
  return JSON.parse(readFileSync(path, "utf8")) as BuildInfo;
}

export function readPeArchitecture(path: string): "x64" | "x86" | "arm64" {
  const fd = openSync(path, "r");
  let machine: number;
  try {
    const dosHeader = Buffer.alloc(64);
    if (readSync(fd, dosHeader, 0, dosHeader.length, 0) !== dosHeader.length
      || dosHeader.toString("ascii", 0, 2) !== "MZ") {
      throw new Error(`${basename(path)} 不是有效的 PE 文件：缺少 MZ 头`);
    }
    const peOffset = dosHeader.readUInt32LE(0x3c);
    const peHeader = Buffer.alloc(6);
    if (readSync(fd, peHeader, 0, peHeader.length, peOffset) !== peHeader.length
      || peHeader.toString("ascii", 0, 4) !== "PE\0\0") {
      throw new Error(`${basename(path)} 不是有效的 PE 文件：缺少 PE 签名`);
    }
    machine = peHeader.readUInt16LE(4);
  } finally {
    closeSync(fd);
  }
  const architectures: Record<number, "x64" | "x86" | "arm64"> = {
    0x8664: "x64",
    0x014c: "x86",
    0xaa64: "arm64",
  };
  const architecture = architectures[machine];
  if (!architecture) throw new Error(`不支持的 PE machine type: 0x${machine.toString(16)}`);
  return architecture;
}

export interface InstalledFileStatus {
  relativePath: string;
  exists: boolean;
  isFile: boolean;
  size: number;
}

export function criticalInstalledFiles(target: ReleaseTarget | string): InstalledFileStatus[] {
  const mac = typeof target !== "string" && target.platform === "darwin";
  const root = typeof target === "string" ? target : target.root;
  const required = mac
    ? [
        join("Contents", "Info.plist"),
        join("Contents", "MacOS", basename((target as ReleaseTarget).executable)),
        join("Contents", "Resources", "app.asar"),
        join("Contents", "Resources", "app-update.yml"),
        join("Contents", "Resources", "build-info.json"),
        join("Contents", "Resources", "navos-mind", "gateway", "node-runtime-env.mjs"),
        join("Contents", "Frameworks", "Electron Framework.framework", "Versions", "A", "Electron Framework"),
      ]
    : [
        "resources.pak",
        "icudtl.dat",
        "snapshot_blob.bin",
        "Uninstall navos.exe",
        join("resources", "app.asar"),
        join("resources", "app-update.yml"),
        join("resources", "build-info.json"),
        join("resources", "elevate.exe"),
        join("resources", "navos-mind", "gateway.asar"),
      ];
  return required.map((relativePath) => {
    const path = join(root, relativePath);
    const exists = existsSync(path);
    const stat = exists ? statSync(path) : undefined;
    return {
      relativePath,
      exists,
      isFile: stat?.isFile() ?? false,
      size: stat?.size ?? 0,
    };
  });
}

export function validateReleaseTargetShape(target: ReleaseTarget): void {
  const stat = lstatSync(target.path);
  if (stat.isSymbolicLink()) throw new Error("L6 目标必须是非符号链接");
  const extension = extname(target.path).toLowerCase();
  if (target.platform === "darwin") {
    if (target.mode === "installed-tree") {
      if (!stat.isDirectory() || extension !== ".app") throw new Error("macOS installed-tree 模式要求目标指向 .app 目录");
      const exe = lstatSync(target.executable);
      if (!exe.isFile() || exe.isSymbolicLink()) throw new Error("Contents/MacOS 主程序必须是非符号链接普通文件");
      return;
    }
    if (!stat.isFile() || ![".dmg", ".pkg"].includes(extension)) throw new Error("macOS installer 模式要求目标指向 .dmg / .pkg 文件");
    return;
  }
  if (!stat.isFile()) throw new Error("L6 目标必须是非符号链接普通文件");
  if (extension !== ".exe") {
    throw new Error(`${target.mode} 模式当前要求目标指向 .exe`);
  }
  if (target.mode === "installer") {
    const name = basename(target.path).toLowerCase();
    if (name === "navos.exe" || name.startsWith("uninstall")) {
      throw new Error("installer 模式必须指向真正安装器，不能是主程序或卸载器");
    }
  }
}
