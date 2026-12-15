/**
 * Navos 升级契约测试：旧版插件安装索引 plugins/installs.json → SQLite。
 * 老用户（OpenClaw 5.27 起）装过的插件记录就在这个文件里；导入失败 = 升级后已装插件丢失/要重装。
 * 被测：plugin-install-index.navos-legacy-import.ts
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readPersistedInstalledPluginIndex } from "../../plugins/installed-plugin-index-store.js";
import { closeOpenClawStateDatabaseForTest } from "../../state/openclaw-state-db.js";
import {
  importNavosLegacyPluginInstallIndex,
  readLegacyInstalledPluginIndex,
} from "./plugin-install-index.navos-legacy-import.js";

let dir: string;
let stateDir: string;
let env: NodeJS.ProcessEnv;
const rec = (spec: string) => ({ source: "npm", spec, installPath: "/opt/navos-contract/plugin" });
const write = (name: string, body: unknown) => {
  const file = path.join(dir, name);
  fs.writeFileSync(file, typeof body === "string" ? body : JSON.stringify(body));
  return file;
};

beforeEach(() => {
  closeOpenClawStateDatabaseForTest();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "navos-plugin-index-"));
  stateDir = path.join(dir, "state");
  fs.mkdirSync(stateDir, { recursive: true });
  env = { ...process.env, OPENCLAW_STATE_DIR: stateDir };
});
afterEach(() => {
  closeOpenClawStateDatabaseForTest();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("readLegacyInstalledPluginIndex", () => {
  it("顶层 installRecords 形态", () => {
    const index = readLegacyInstalledPluginIndex(write("a.json", { installRecords: { demo: rec("demo@1.0.0") } }));
    expect(index?.installRecords.demo).toMatchObject({ source: "npm", spec: "demo@1.0.0" });
    expect(index?.plugins).toEqual([]);
  });

  it("顶层 records 形态（更早的字段名）", () => {
    const index = readLegacyInstalledPluginIndex(write("b.json", { records: { demo: rec("demo@2.0.0") } }));
    expect(index?.installRecords.demo).toMatchObject({ spec: "demo@2.0.0" });
  });

  it("嵌入 plugins[].installRecord 形态；没有 installRecord 的插件被跳过", () => {
    const index = readLegacyInstalledPluginIndex(
      write("c.json", { plugins: [{ pluginId: "one", installRecord: rec("one@1.0.0") }, { pluginId: "no-record" }] }),
    );
    expect(Object.keys(index?.installRecords ?? {})).toEqual(["one"]);
  });

  it.each([
    ["文件不是 JSON", "{oops"],
    ["顶层不是对象", "[1,2,3]"],
    ["对象但没有任何安装记录字段", { foo: 1 }],
    ["installRecords 里有非法记录", { installRecords: { bad: { source: "bogus" } } }],
    ["plugins 里有非对象元素", { plugins: ["x"] }],
    ["plugins 的 installRecord 缺 pluginId", { plugins: [{ installRecord: rec("x@1") }] }],
    ["plugins 全都没有 installRecord", { plugins: [{ pluginId: "a" }] }],
  ])("无法识别 → null：%s", (_n, body) => {
    expect(readLegacyInstalledPluginIndex(write("bad.json", body as never))).toBeNull();
  });

  it("文件不存在 → null（不抛错）", () => {
    expect(readLegacyInstalledPluginIndex(path.join(dir, "nope.json"))).toBeNull();
  });
});

describe("importNavosLegacyPluginInstallIndex", () => {
  it("源文件不存在 → 无变更无告警", async () => {
    await expect(importNavosLegacyPluginInstallIndex({ sourcePath: path.join(dir, "installs.json"), stateDir, env })).resolves.toEqual({
      changes: [],
      warnings: [],
    });
  });

  it("成功：写入 SQLite、源文件改名为 .migrated，已装插件记录可读回", async () => {
    const source = write("installs.json", { installRecords: { demo: rec("demo@1.0.0"), other: rec("other@3.1.0") } });
    const result = await importNavosLegacyPluginInstallIndex({ sourcePath: source, stateDir, env });
    expect(result.warnings).toEqual([]);
    expect(result.changes.join("\n")).toMatch(/Imported plugin install index into SQLite and archived .*installs\.json\.migrated/);
    expect(fs.existsSync(source)).toBe(false);
    expect(fs.existsSync(`${source}.migrated`)).toBe(true);
    const persisted = await readPersistedInstalledPluginIndex({ stateDir, env });
    expect(Object.keys(persisted?.installRecords ?? {}).sort()).toEqual(["demo", "other"]);
    expect(persisted?.installRecords.other).toMatchObject({ spec: "other@3.1.0" });
  });

  it("无法解析：源文件原样保留并告警，库里不写任何东西", async () => {
    const source = write("installs.json", "{oops");
    const result = await importNavosLegacyPluginInstallIndex({ sourcePath: source, stateDir, env });
    expect(result.changes).toEqual([]);
    expect(result.warnings.join("\n")).toMatch(/could not be parsed. It was left unchanged/);
    expect(fs.existsSync(source)).toBe(true);
    expect(await readPersistedInstalledPluginIndex({ stateDir, env })).toBeNull();
  });

  it("已存在 .migrated 时再导入：不覆盖旧归档，只删除重复的源文件（重试安全）", async () => {
    const source = write("installs.json", { installRecords: { demo: rec("demo@1.0.0") } });
    fs.writeFileSync(`${source}.migrated`, "previous-archive");
    await importNavosLegacyPluginInstallIndex({ sourcePath: source, stateDir, env });
    expect(fs.existsSync(source)).toBe(false);
    expect(fs.readFileSync(`${source}.migrated`, "utf8")).toBe("previous-archive");
  });
});
