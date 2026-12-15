/**
 * Navos 升级契约测试：旧版定时任务库（cron/jobs.json + jobs-state.json）读取、合并、归档。
 * 老用户的「定时任务」就在这两个文件里；这里锁住升级时读得对、合得对、归档安全可回滚。
 * 被测：legacy-store.navos-legacy-migration.ts、migration-ledger.navos-legacy.ts
 * 注意：与上游 legacy-repair.test.ts（期望「遇到退役 jobs.json 就拒绝」）相悖是有意的 —— Navos 选择导入。
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { closeOpenClawStateDatabaseForTest, openOpenClawStateDatabase } from "../../../state/openclaw-state-db.js";
import {
  acquireLegacyCronMigrationReceipt,
  hasLegacyCronMigrationReceipt,
  hasLegacyCronMigrationReceiptReadOnly,
} from "./migration-ledger.navos-legacy.js";
import {
  archiveLegacyCronFile,
  archiveLegacyCronStoreForMigration,
  assertLegacyCronMigrationSourceCurrent,
  legacyCronStoreFilesExist,
  loadLegacyCronStoreForMigration,
  mergeLegacyCronJobs,
  resolveLegacyCronMigrationId,
} from "./legacy-store.navos-legacy-migration.js";

let dir: string;
let storePath: string;
let statePath: string;
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const write = (file: string, body: unknown) => fs.writeFileSync(file, typeof body === "string" ? body : JSON.stringify(body));

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "navos-cron-legacy-"));
  storePath = path.join(dir, "jobs.json");
  statePath = path.join(dir, "jobs-state.json");
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("loadLegacyCronStoreForMigration", () => {
  it("文件不存在 → 空库，不抛错，没有迁移源", async () => {
    const loaded = await loadLegacyCronStoreForMigration(storePath);
    expect(loaded.store).toEqual({ version: 1, jobs: [] });
    expect(loaded.migrationSource).toBeUndefined();
  });

  it("两种根形态都认：{version,jobs:[…]} 与直接数组；记录条数与源哈希正确", async () => {
    const jobs = [{ id: "j1", name: "a", schedule: { kind: "every", everyMs: 60000 } }];
    write(storePath, { version: 1, jobs });
    const a = await loadLegacyCronStoreForMigration(storePath);
    expect(a.store.jobs).toHaveLength(1);
    expect(a.migrationSource).toMatchObject({ sourcePath: storePath, sourceRecordCount: 1 });
    expect(a.migrationSource!.sourceSha256).toBe(sha(JSON.stringify({ version: 1, jobs })));
    write(storePath, jobs);
    const b = await loadLegacyCronStoreForMigration(storePath);
    expect(b.store.jobs).toHaveLength(1);
  });

  it("JSON5 容错：带注释/尾逗号的旧文件也能读；彻底损坏则报错且带路径", async () => {
    write(storePath, '{ version: 1, jobs: [ { id: "j1", }, ], /* note */ }');
    expect((await loadLegacyCronStoreForMigration(storePath)).store.jobs).toHaveLength(1);
    write(storePath, "{{{{");
    await expect(loadLegacyCronStoreForMigration(storePath)).rejects.toThrow(/Failed to parse cron store at .*jobs\.json/);
  });

  it("非对象行被隔离到 invalidConfigRows，其余照常导入，位置索引保留", async () => {
    write(storePath, { version: 1, jobs: [{ id: "ok1" }, "garbage", 42, { id: "ok2" }] });
    const loaded = await loadLegacyCronStoreForMigration(storePath);
    expect(loaded.configJobIndexes).toEqual([0, 3]);
    expect(loaded.invalidConfigRows.map((r) => [r.sourceIndex, r.reason])).toEqual([
      [1, "non-object-row"],
      [2, "non-object-row"],
    ]);
  });

  it("没有 id/jobId 的任务获得稳定的迁移身份（位置 + 内容摘要），带 id 的不生成", async () => {
    const anonymous = { name: "no-id", schedule: { kind: "every", everyMs: 1000 } };
    write(storePath, { version: 1, jobs: [{ id: "has-id" }, anonymous, { jobId: "legacy-jobid" }] });
    const loaded = await loadLegacyCronStoreForMigration(storePath);
    const [withId, anon, withJobId] = loaded.store.jobs as unknown as Array<Record<string, unknown>>;
    expect(resolveLegacyCronMigrationId(withId!)).toBeUndefined();
    expect(resolveLegacyCronMigrationId(withJobId!)).toBeUndefined();
    expect(resolveLegacyCronMigrationId(anon!)).toBe(`cron-migrated-1-${sha(JSON.stringify(anonymous))}`);
  });

  it("文件时代的 human createdActor 来源被改成 unknown（旧版没有持久化 origin）", async () => {
    write(storePath, { version: 1, jobs: [{ id: "h1", createdActor: { type: "human", source: "ui" } }] });
    const job = (await loadLegacyCronStoreForMigration(storePath)).store.jobs[0] as unknown as Record<string, any>;
    expect(job.createdActor).toEqual({ type: "human", source: "unknown" });
  });

  it("没有状态文件：补 state 对象；updatedAtMs 缺失时取 createdAtMs", async () => {
    write(storePath, { version: 1, jobs: [{ id: "n1", createdAtMs: 1234 }] });
    const job = (await loadLegacyCronStoreForMigration(storePath)).store.jobs[0] as unknown as Record<string, any>;
    expect(job.state).toEqual({});
    expect(job.updatedAtMs).toBe(1234);
  });

  it("jobs-state.json 的运行时状态合并回任务；哈希计入迁移源", async () => {
    write(storePath, { version: 1, jobs: [{ id: "s1", createdAtMs: 1, schedule: { kind: "every", everyMs: 60000 } }] });
    const stateBody = { version: 1, jobs: { s1: { updatedAtMs: 999, state: { lastRunAtMs: 500, nextRunAtMs: 1500 } } } };
    write(statePath, stateBody);
    const loaded = await loadLegacyCronStoreForMigration(storePath);
    const job = loaded.store.jobs[0] as unknown as Record<string, any>;
    expect(job.updatedAtMs).toBe(999);
    expect(job.state).toMatchObject({ lastRunAtMs: 500, nextRunAtMs: 1500 });
    expect(loaded.migrationSource!.stateSha256).toBe(sha(JSON.stringify(stateBody)));
    expect(loaded.configJobRuntimeEntries[0]).toMatchObject({ updatedAtMs: 999 });
  });

  it("状态里记录的调度身份与当前任务不一致 → 丢弃 nextRunAtMs（避免按旧排期误触发）", async () => {
    write(storePath, { version: 1, jobs: [{ id: "s2", createdAtMs: 1, schedule: { kind: "every", everyMs: 60000 } }] });
    write(statePath, {
      version: 1,
      jobs: { s2: { updatedAtMs: 5, scheduleIdentity: "stale-identity", state: { nextRunAtMs: 777, lastRunAtMs: 3 } } },
    });
    const job = (await loadLegacyCronStoreForMigration(storePath)).store.jobs[0] as unknown as Record<string, any>;
    expect(job.state.nextRunAtMs).toBeUndefined();
    expect(job.state.lastRunAtMs).toBe(3);
  });

  it("状态文件损坏/版本不对 → 当作没有状态文件，不抛错", async () => {
    write(storePath, { version: 1, jobs: [{ id: "s3", createdAtMs: 8 }] });
    write(statePath, { version: 2, jobs: {} });
    const loaded = await loadLegacyCronStoreForMigration(storePath);
    expect((loaded.store.jobs[0] as unknown as Record<string, any>).updatedAtMs).toBe(8);
  });

  it("旧版把运行时状态内联在任务里：保留内联 state，不再覆盖", async () => {
    write(storePath, { version: 1, jobs: [{ id: "i1", state: { lastRunAtMs: 42 } }] });
    const job = (await loadLegacyCronStoreForMigration(storePath)).store.jobs[0] as unknown as Record<string, any>;
    expect(job.state).toEqual({ lastRunAtMs: 42 });
  });
});

describe("assertLegacyCronMigrationSourceCurrent / legacyCronStoreFilesExist", () => {
  it("源未变 → 通过；源被改 / 状态被改 / 状态凭空出现 → 拒绝", async () => {
    write(storePath, { version: 1, jobs: [{ id: "a" }] });
    const { migrationSource } = await loadLegacyCronStoreForMigration(storePath);
    await expect(assertLegacyCronMigrationSourceCurrent(migrationSource!)).resolves.toBeUndefined();
    write(statePath, { version: 1, jobs: {} });
    await expect(assertLegacyCronMigrationSourceCurrent(migrationSource!)).rejects.toThrow("legacy cron state appeared");
    fs.rmSync(statePath);
    write(storePath, { version: 1, jobs: [{ id: "a" }, { id: "b" }] });
    await expect(assertLegacyCronMigrationSourceCurrent(migrationSource!)).rejects.toThrow("legacy cron source changed");
  });

  it("带状态文件时状态被改 → 拒绝", async () => {
    write(storePath, { version: 1, jobs: [{ id: "a" }] });
    write(statePath, { version: 1, jobs: {} });
    const { migrationSource } = await loadLegacyCronStoreForMigration(storePath);
    write(statePath, { version: 1, jobs: { a: {} } });
    await expect(assertLegacyCronMigrationSourceCurrent(migrationSource!)).rejects.toThrow("legacy cron state changed");
  });

  it("legacyCronStoreFilesExist：只要 jobs.json 或 jobs-state.json 任一存在即为真", async () => {
    expect(await legacyCronStoreFilesExist(storePath)).toBe(false);
    write(statePath, "{}");
    expect(await legacyCronStoreFilesExist(storePath)).toBe(true);
    fs.rmSync(statePath);
    write(storePath, "{}");
    expect(await legacyCronStoreFilesExist(storePath)).toBe(true);
    // 非 .json 结尾的库路径：状态文件名为 "<path>-state.json"
    const bare = path.join(dir, "cronstore");
    write(`${bare}-state.json`, "{}");
    expect(await legacyCronStoreFilesExist(bare)).toBe(true);
  });
});

describe("archiveLegacyCronFile / archiveLegacyCronStoreForMigration", () => {
  it("归档为 .migrated；已存在时依次用 .migrated.2、.migrated.3，不覆盖任何历史归档", async () => {
    write(storePath, "v1");
    fs.writeFileSync(`${storePath}.migrated`, "older");
    const first = await archiveLegacyCronFile(storePath);
    expect(first).toEqual({ ok: true, archivePath: `${storePath}.migrated.2` });
    expect(fs.readFileSync(`${storePath}.migrated`, "utf8")).toBe("older");
    expect(fs.readFileSync(`${storePath}.migrated.2`, "utf8")).toBe("v1");
    expect(fs.existsSync(storePath)).toBe(false);
  });

  it("源不存在 → ok 且无 archivePath（幂等）", async () => {
    expect(await archiveLegacyCronFile(storePath)).toEqual({ ok: true });
  });

  it("期望哈希对不上（导入后被改过）→ 拒绝归档并把文件还原回原位", async () => {
    write(storePath, "changed-after-import");
    const outcome = await archiveLegacyCronFile(storePath, sha("what-we-imported"));
    expect(outcome.ok).toBe(false);
    expect((outcome as { reason: string }).reason).toMatch(/changed after it was imported/);
    expect(fs.readFileSync(storePath, "utf8")).toBe("changed-after-import");
    expect(fs.existsSync(`${storePath}.migrated`)).toBe(false);
  });

  it("整库归档：先状态后主文件，两者都带上 .migrated", async () => {
    write(storePath, { version: 1, jobs: [{ id: "a" }] });
    write(statePath, { version: 1, jobs: {} });
    const { migrationSource } = await loadLegacyCronStoreForMigration(storePath);
    expect(await archiveLegacyCronStoreForMigration(storePath, migrationSource)).toEqual({ ok: true });
    expect(fs.existsSync(storePath)).toBe(false);
    expect(fs.existsSync(statePath)).toBe(false);
    expect(fs.existsSync(`${storePath}.migrated`)).toBe(true);
    expect(fs.existsSync(`${statePath}.migrated`)).toBe(true);
  });

  it("导入后又冒出新的状态文件 → 拒绝归档，主文件原地不动（不丢用户新数据）", async () => {
    write(storePath, { version: 1, jobs: [{ id: "a" }] });
    const { migrationSource } = await loadLegacyCronStoreForMigration(storePath); // 当时没有状态文件
    write(statePath, { version: 1, jobs: {} });
    const outcome = await archiveLegacyCronStoreForMigration(storePath, migrationSource);
    expect(outcome.ok).toBe(false);
    expect((outcome as { failures: Array<{ reason: string }> }).failures[0]!.reason).toMatch(/state appeared after the store was imported/);
    expect(fs.existsSync(storePath)).toBe(true);
  });

  it("主文件在导入后被改 → 整体回滚：已归档的状态文件被还原", async () => {
    write(storePath, { version: 1, jobs: [{ id: "a" }] });
    write(statePath, { version: 1, jobs: {} });
    const { migrationSource } = await loadLegacyCronStoreForMigration(storePath);
    write(storePath, { version: 1, jobs: [{ id: "a" }, { id: "edited" }] });
    const outcome = await archiveLegacyCronStoreForMigration(storePath, migrationSource);
    expect(outcome.ok).toBe(false);
    expect(fs.existsSync(statePath)).toBe(true); // 回滚成功
    expect(fs.existsSync(`${statePath}.migrated`)).toBe(false);
    expect(fs.existsSync(storePath)).toBe(true);
  });

  it("没有迁移源（调用方不传 source）时直接按文件名归档两个文件", async () => {
    write(storePath, "{}");
    write(statePath, "{}");
    expect(await archiveLegacyCronStoreForMigration(storePath)).toEqual({ ok: true });
    expect(fs.existsSync(`${storePath}.migrated`) && fs.existsSync(`${statePath}.migrated`)).toBe(true);
  });
});

describe("mergeLegacyCronJobs", () => {
  it("按 id / jobId / 迁移身份去重；当前库里已有的不被旧任务覆盖，其余追加并计数", () => {
    const current = [{ id: "a" }, { jobId: "b" }];
    const legacyAnon = { name: "anon" };
    const legacy = [{ id: "a", name: "old-a" }, { jobId: "b" }, { id: "c" }, { id: "c", name: "dup-in-legacy" }, legacyAnon];
    const merged = mergeLegacyCronJobs({ currentJobs: current, legacyJobs: legacy });
    expect(merged.importedCount).toBe(2); // c 与匿名任务（匿名无身份时不去重，会被追加）
    expect(merged.jobs.map((j) => j.id ?? j.jobId ?? j.name)).toEqual(["a", "b", "c", "anon"]);
    expect((merged.jobs[0] as Record<string, unknown>).name).toBeUndefined();
  });
});

describe("migration-ledger（迁移回执）", () => {
  const source = (key = "cron-json:k1") => ({
    sourceKey: key, sourcePath: "/x/jobs.json", sourceSha256: "a".repeat(64), statePath: "/x/jobs-state.json",
    stateSha256: "b".repeat(64), sourceSizeBytes: 10, sourceRecordCount: 2,
  });
  let prevState: string | undefined;
  beforeEach(() => {
    closeOpenClawStateDatabaseForTest();
    prevState = process.env.OPENCLAW_STATE_DIR;
    process.env.OPENCLAW_STATE_DIR = path.join(dir, "state");
    fs.mkdirSync(process.env.OPENCLAW_STATE_DIR, { recursive: true });
  });
  afterEach(() => {
    closeOpenClawStateDatabaseForTest();
    if (prevState === undefined) delete process.env.OPENCLAW_STATE_DIR;
    else process.env.OPENCLAW_STATE_DIR = prevState;
  });

  it("没有状态库时只读检查返回 false，且不会创建数据库", () => {
    expect(hasLegacyCronMigrationReceiptReadOnly(source())).toBe(false);
    expect(fs.existsSync(path.join(dir, "state", "state", "openclaw.sqlite"))).toBe(false);
  });

  it("首次领取回执返回 true 并落库；同一源再次领取返回 false（重试不重复导入）", () => {
    const { db } = openOpenClawStateDatabase();
    expect(hasLegacyCronMigrationReceipt(source())).toBe(false);
    expect(acquireLegacyCronMigrationReceipt(db, source())).toBe(true);
    expect(hasLegacyCronMigrationReceipt(source())).toBe(true);
    expect(acquireLegacyCronMigrationReceipt(db, source())).toBe(false);
    const row = db.prepare("SELECT migration_kind, target_table, status, source_record_count, removed_source FROM migration_sources WHERE source_key = ?").get("cron-json:k1") as Record<string, unknown>;
    expect(row).toMatchObject({ migration_kind: "legacy-cron-json", target_table: "cron_jobs", status: "completed", source_record_count: 2, removed_source: 0 });
  });

  it("不同源互不影响；只读检查能读到已落库的回执", () => {
    const { db } = openOpenClawStateDatabase();
    acquireLegacyCronMigrationReceipt(db, source("cron-json:k1"));
    expect(hasLegacyCronMigrationReceipt(source("cron-json:k2"))).toBe(false);
    expect(hasLegacyCronMigrationReceiptReadOnly(source("cron-json:k1"))).toBe(true);
    expect(hasLegacyCronMigrationReceiptReadOnly(source("cron-json:k2"))).toBe(false);
  });
});
