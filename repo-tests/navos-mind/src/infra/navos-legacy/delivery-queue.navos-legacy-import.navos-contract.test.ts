/**
 * Navos 升级契约测试：旧版文件式投递队列 → SQLite 的整体导入（migrateLegacyDeliveryQueues）。
 * 场景全部用「旧版目录结构」构造：<stateDir>/delivery-queue/*.json、failed/*.json、*.delivered、session-delivery-queue/…
 * 这是老用户升级后「升级前没发出去的消息」会怎样的直接证据：
 *   - 近期 pending → 进入 SQLite 队列，源文件归档（.migrated 或备份），不丢；
 *   - ≥72 小时的 pending / 入队时间不可信 → 不重放（防止升级后突然把几天前的消息发出去），但原文保留供人工复核；
 *   - 已有 .delivered 标记的 → 不重放（防止重复发送）；
 *   - 损坏的 JSON → 原地保留并告警，不阻塞其它条目；
 *   - 再跑一次 → 幂等，不重复插入。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { closeOpenClawStateDatabaseForTest, openOpenClawStateDatabase } from "../../state/openclaw-state-db.js";
import { migrateLegacyDeliveryQueues } from "./delivery-queue.navos-legacy-import.js";

const HOUR = 3_600_000;
let stateDir: string;
const env = () => ({ ...process.env, OPENCLAW_STATE_DIR: stateDir });

function writeJson(rel: string, body: unknown) {
  const file = path.join(stateDir, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof body === "string" ? body : JSON.stringify(body));
  return file;
}
function rows() {
  const { db } = openOpenClawStateDatabase({ env: env() });
  return db
    .prepare("SELECT queue_name, id, status, retry_count, failed_at FROM delivery_queue_entries ORDER BY queue_name, id")
    .all() as Array<{ queue_name: string; id: string; status: string; retry_count: number; failed_at: number | null }>;
}
const names = (dir: string) => (fs.existsSync(path.join(stateDir, dir)) ? fs.readdirSync(path.join(stateDir, dir)).sort() : []);

beforeEach(() => {
  closeOpenClawStateDatabaseForTest();
  stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "navos-dq-import-"));
});
afterEach(() => {
  closeOpenClawStateDatabaseForTest();
  fs.rmSync(stateDir, { recursive: true, force: true });
});

describe("migrateLegacyDeliveryQueues", () => {
  it("没有旧队列 → 无变更、无告警", async () => {
    await expect(migrateLegacyDeliveryQueues({ stateDir })).resolves.toEqual({ changes: [], warnings: [] });
  });

  it("近期 pending：导入 SQLite，保留重试次数，源文件被归档而不是丢弃", async () => {
    const now = Date.now();
    writeJson("delivery-queue/m1.json", { id: "m1", enqueuedAt: now - HOUR, retryCount: 2, channel: "feishu", to: "t1", payloads: [{ text: "hi" }] });
    const result = await migrateLegacyDeliveryQueues({ stateDir });
    expect(rows()).toEqual([{ queue_name: "outbound", id: "m1", status: "pending", retry_count: 2, failed_at: null }]);
    expect(result.changes.join("\n")).toMatch(/Migrated 1 outbound delivery queue entry/);
    expect(result.warnings).toEqual([]);
    // 原 JSON 不再留在队列目录里；内容仍可在归档/备份中找到
    expect(names("delivery-queue").includes("m1.json")).toBe(false);
  });

  it("outbound 与 session 两个队列分别导入，互不串", async () => {
    const now = Date.now();
    writeJson("delivery-queue/o1.json", { id: "o1", enqueuedAt: now - HOUR });
    writeJson("session-delivery-queue/s1.json", { id: "s1", enqueuedAt: now - HOUR });
    await migrateLegacyDeliveryQueues({ stateDir });
    expect(rows().map((r) => `${r.queue_name}:${r.id}`)).toEqual(["outbound:o1", "session:s1"]);
  });

  it("≥72 小时的 pending 不重放，但原文保留并给出复核提示", async () => {
    const old = Date.now() - 73 * HOUR;
    writeJson("delivery-queue/old.json", { id: "old", enqueuedAt: old, payloads: [{ text: "stale" }] });
    const result = await migrateLegacyDeliveryQueues({ stateDir });
    expect(rows()).toEqual([]);
    expect(result.warnings.join("\n")).toMatch(/Did not replay .*at least 72 hours old.*Do not restore it to the queue/s);
    // 内容没有丢：队列目录里要么还在、要么以 .migrated/备份形式存在
    const all = [...names("delivery-queue")];
    expect(all.some((n) => n.startsWith("old.json"))).toBe(true);
  });

  it("入队时间缺失或在未来 → 视为不可信，不重放", async () => {
    writeJson("delivery-queue/nots.json", { id: "nots" });
    writeJson("delivery-queue/future.json", { id: "future", enqueuedAt: Date.now() + 10 * HOUR });
    const result = await migrateLegacyDeliveryQueues({ stateDir });
    expect(rows()).toEqual([]);
    expect(result.warnings.filter((w) => w.includes("unverified enqueue time")).length).toBe(2);
  });

  it("已有 .delivered 标记 → 视为已投递，不重放（同名或同 id 都算）", async () => {
    const now = Date.now();
    writeJson("delivery-queue/d1.json", { id: "d1", enqueuedAt: now - HOUR });
    writeJson("delivery-queue/d1.delivered", "{}");
    writeJson("delivery-queue/other-name.json", { id: "d2", enqueuedAt: now - HOUR });
    writeJson("delivery-queue/d2.delivered", "{}");
    await migrateLegacyDeliveryQueues({ stateDir });
    expect(rows()).toEqual([]);
  });

  it("损坏的 JSON：原地保留并告警，不影响其它条目", async () => {
    const now = Date.now();
    writeJson("delivery-queue/good.json", { id: "good", enqueuedAt: now - HOUR });
    const bad = writeJson("delivery-queue/bad.json", "{not json");
    const result = await migrateLegacyDeliveryQueues({ stateDir });
    expect(rows().map((r) => r.id)).toEqual(["good"]);
    expect(fs.existsSync(bad)).toBe(true);
    expect(result.warnings.join("\n")).toMatch(/Left malformed outbound delivery queue source .*bad\.json in place/);
    // 有被拒绝的条目时不能标成「可恢复」
    expect(result.warningDisposition).toBeUndefined();
  });

  it("JSON 不是对象（数组 / 字符串）同样按损坏处理", async () => {
    writeJson("delivery-queue/arr.json", "[1,2]");
    const result = await migrateLegacyDeliveryQueues({ stateDir });
    expect(rows()).toEqual([]);
    expect(result.warnings.join("\n")).toMatch(/expected a queue entry object/);
  });

  it("failed 项：带保留证据的导入为 failed 并保留失败时间；没有证据的不导入", async () => {
    const now = Date.now();
    writeJson("delivery-queue/failed/keep.json", { id: "keep", enqueuedAt: now - 5 * HOUR, failedAt: now - 4 * HOUR, retainOnFailure: true });
    writeJson("delivery-queue/failed/drop.json", { id: "drop", enqueuedAt: now - 5 * HOUR });
    await migrateLegacyDeliveryQueues({ stateDir });
    const imported = rows();
    expect(imported.map((r) => [r.id, r.status])).toEqual([["keep", "failed"]]);
    expect(Number(imported[0]!.failed_at)).toBe(now - 4 * HOUR);
  });

  it("幂等：同一批源再执行一次，不会重复插入也不会报错", async () => {
    const now = Date.now();
    writeJson("delivery-queue/m1.json", { id: "m1", enqueuedAt: now - HOUR });
    await migrateLegacyDeliveryQueues({ stateDir });
    const second = await migrateLegacyDeliveryQueues({ stateDir });
    expect(rows().map((r) => r.id)).toEqual(["m1"]);
    expect(second.warnings).toEqual([]);
  });

  it("目标库里已有同 id 但内容不同的行 → 冲突：不覆盖、源文件原地保留、给出提示", async () => {
    const now = Date.now();
    writeJson("delivery-queue/c1.json", { id: "c1", enqueuedAt: now - HOUR, retryCount: 1 });
    // 先让库里有一条同 id、不同 retry_count 的行
    const { db } = openOpenClawStateDatabase({ env: env() });
    db.prepare(
      `INSERT INTO delivery_queue_entries (queue_name, id, status, entry_kind, session_key, channel, target, account_id, retry_count, last_attempt_at, last_error, recovery_state, platform_send_started_at, entry_json, enqueued_at, updated_at, failed_at)
       VALUES ('outbound','c1','pending',NULL,NULL,NULL,NULL,NULL,9,NULL,NULL,NULL,NULL,'{}',?,?,NULL)`,
    ).run(now, now);
    const result = await migrateLegacyDeliveryQueues({ stateDir });
    expect(rows().map((r) => [r.id, Number(r.retry_count)])).toEqual([["c1", 9]]);
    expect(result.warnings.join("\n")).toMatch(/already existed in shared state: c1/);
    expect(fs.existsSync(path.join(stateDir, "delivery-queue", "c1.json"))).toBe(true);
  });

  it("带媒体的不重放项（超 72 小时）：spool 里的媒体被备份到 <源文件>.media.migrated，提示里给出备份目录", async () => {
    const spool = path.join(stateDir, "delivery-queue-media");
    fs.mkdirSync(spool, { recursive: true });
    const mediaName = "123e4567-e89b-12d3-a456-426614174000.png";
    const mediaPath = path.join(spool, mediaName);
    fs.writeFileSync(mediaPath, "png-bytes");
    writeJson("delivery-queue/withmedia.json", {
      id: "withmedia",
      enqueuedAt: Date.now() - 80 * HOUR,
      payloads: [{ text: "pic", mediaUrl: mediaPath }],
    });
    const result = await migrateLegacyDeliveryQueues({ stateDir });
    expect(rows()).toEqual([]);
    const archiveDirs = names("delivery-queue").filter((n) => n.endsWith(".media.migrated"));
    expect(archiveDirs.length).toBe(1);
    const copies = fs.readdirSync(path.join(stateDir, "delivery-queue", archiveDirs[0]!));
    expect(copies.length).toBe(1);
    expect(copies[0]!.startsWith(`${mediaName}.`)).toBe(true);
    expect(result.warnings.join("\n")).toMatch(/queue-owned media copies: .*\.media\.migrated/);
  });

  it("failed 项带媒体：同样先备份媒体再退休源文件", async () => {
    const spool = path.join(stateDir, "delivery-queue-media");
    fs.mkdirSync(spool, { recursive: true });
    const mediaName = "223e4567-e89b-12d3-a456-426614174000.jpg";
    const mediaPath = path.join(spool, mediaName);
    fs.writeFileSync(mediaPath, "jpg-bytes");
    const now = Date.now();
    writeJson("delivery-queue/failed/fm.json", {
      id: "fm", enqueuedAt: now - 5 * HOUR, failedAt: now - 4 * HOUR, retainOnFailure: true,
      payloads: [{ mediaUrls: [mediaPath] }],
    });
    await migrateLegacyDeliveryQueues({ stateDir });
    expect(rows().map((r) => [r.id, r.status])).toEqual([["fm", "failed"]]);
    const failedDir = names("delivery-queue/failed");
    expect(failedDir.some((n) => n.endsWith(".media.migrated"))).toBe(true);
  });
});
