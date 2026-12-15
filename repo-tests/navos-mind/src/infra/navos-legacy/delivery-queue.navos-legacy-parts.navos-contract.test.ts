/**
 * Navos 升级契约测试：旧版「文件式投递队列」(delivery-queue/、session-delivery-queue/) 的导入零件。
 * 被测：delivery-queue.navos-legacy-{files,row,media}.ts
 * 背景：main(OpenClaw 2026.5.27) 把待发消息存成 JSON 文件；上游 10.4 改为 SQLite 并删掉了文件导入，
 *       Navos 用 NAVOS PATCH 保留，升级后 doctor 把旧队列搬进 SQLite。这里锁住：识别哪些文件算队列、
 *       怎样转成行、哪些媒体路径允许被备份（不读任意路径、不拉 URL）。
 * 编排整体导入见 delivery-queue.navos-legacy-import.navos-contract.test.ts。
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  LEGACY_DELIVERY_QUEUE_DIRS,
  detectLegacyDeliveryQueueFiles,
  listLegacyDeliveryQueueArtifacts,
  listLegacyDeliveryQueueDeliveredMarkers,
  listLegacyDeliveryQueueFiles,
  resolveLegacyDeliveryQueuePath,
} from "./delivery-queue.navos-legacy-files.js";
import {
  preserveLegacyDeliveryQueueMedia,
  resolveLegacyDeliveryQueueMediaPaths,
} from "./delivery-queue.navos-legacy-media.js";
import { buildLegacyDeliveryQueueRow, legacyDeliveryQueueRowsMatch } from "./delivery-queue.navos-legacy-row.js";

let stateDir: string;
beforeEach(() => {
  stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "navos-dq-parts-"));
});
afterEach(() => {
  fs.rmSync(stateDir, { recursive: true, force: true });
});

const touch = (...parts: string[]) => {
  const file = path.join(stateDir, ...parts);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, "{}");
  return file;
};

describe("文件清单（files）", () => {
  it("两个旧队列目录的名字是契约：outbound→delivery-queue，session→session-delivery-queue", () => {
    expect(LEGACY_DELIVERY_QUEUE_DIRS.map((d) => [d.queueName, d.dirName])).toEqual([
      ["outbound", "delivery-queue"],
      ["session", "session-delivery-queue"],
    ]);
    expect(resolveLegacyDeliveryQueuePath(stateDir, "delivery-queue")).toBe(path.join(stateDir, "delivery-queue"));
  });

  it("目录不存在 → 空清单，不抛错；detect.hasLegacy=false", () => {
    expect(listLegacyDeliveryQueueFiles(path.join(stateDir, "delivery-queue"))).toEqual([]);
    expect(listLegacyDeliveryQueueArtifacts(stateDir)).toEqual([]);
    expect(detectLegacyDeliveryQueueFiles(stateDir)).toEqual({
      outboundPath: path.join(stateDir, "delivery-queue"),
      sessionPath: path.join(stateDir, "session-delivery-queue"),
      hasLegacy: false,
    });
  });

  it("pending 在队列目录、failed 在 failed/ 子目录；只认 .json 普通文件", () => {
    const pending = touch("delivery-queue", "a.json");
    const failed = touch("delivery-queue", "failed", "b.json");
    touch("delivery-queue", "note.txt");
    touch("delivery-queue", "c.json.migrated");
    fs.mkdirSync(path.join(stateDir, "delivery-queue", "dir.json"));
    const list = listLegacyDeliveryQueueFiles(path.join(stateDir, "delivery-queue"));
    expect(list.map((f) => [f.sourcePath, f.status])).toEqual([
      [pending, "pending"],
      [failed, "failed"],
    ]);
  });

  it("中断的 doctor 认领文件（.doctor-importing[-…]）归并回原文件名，并记录 claimPaths", () => {
    const uuidSuffix = ".doctor-importing-123-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
    touch("delivery-queue", "x.json");
    const claimPlain = touch("delivery-queue", "x.json.doctor-importing");
    const claimUuid = touch("delivery-queue", `x.json${uuidSuffix}`);
    const onlyClaim = touch("delivery-queue", "y.json.doctor-importing");
    const list = listLegacyDeliveryQueueFiles(path.join(stateDir, "delivery-queue"));
    const byName = Object.fromEntries(list.map((f) => [path.basename(f.sourcePath), f]));
    expect(Object.keys(byName).sort()).toEqual(["x.json", "y.json"]);
    expect(byName["x.json"]!.claimPaths.sort()).toEqual([claimPlain, claimUuid].sort());
    // 只剩认领文件（原文件已被搬走）也要还原出源文件名，才能走恢复流程
    expect(byName["y.json"]!.claimPaths).toEqual([onlyClaim]);
  });

  it("已投递标记（.delivered）单独列出，并计入 artifacts 与 hasLegacy", () => {
    const marker = touch("session-delivery-queue", "m1.delivered");
    expect(listLegacyDeliveryQueueDeliveredMarkers(path.join(stateDir, "session-delivery-queue"))).toEqual([marker]);
    expect(listLegacyDeliveryQueueArtifacts(stateDir)).toEqual([marker]);
    expect(detectLegacyDeliveryQueueFiles(stateDir).hasLegacy).toBe(true);
  });
});

describe("转行（row）", () => {
  const NOW = 1_800_000_000_000;

  it("pending：保留原 enqueuedAt / retryCount / lastError，补 id 与队列名", () => {
    const row = buildLegacyDeliveryQueueRow({
      queueName: "outbound",
      id: "e1",
      status: "pending",
      entry: { enqueuedAt: 1000, retryCount: 3, lastAttemptAt: 2000, lastError: "boom", channel: "feishu", to: "t" },
      now: NOW,
    });
    expect(row).not.toBeNull();
    expect(row!.id).toBe("e1");
    expect(row!.queue_name).toBe("outbound");
    expect(row!.status).toBe("pending");
    expect(Number(row!.retry_count)).toBe(3);
    expect(Number(row!.enqueued_at)).toBe(1000);
    expect(Number(row!.last_attempt_at)).toBe(2000);
    expect(row!.last_error).toBe("boom");
    expect(row!.failed_at).toBeNull();
  });

  it("pending：enqueuedAt 非法 / 缺失时用 now；retryCount 非法时归 0", () => {
    for (const bad of [undefined, -1, "x", 1.5, Number.NaN]) {
      const row = buildLegacyDeliveryQueueRow({
        queueName: "outbound",
        id: "e2",
        status: "pending",
        entry: { enqueuedAt: bad, retryCount: bad },
        now: NOW,
      });
      expect(Number(row!.enqueued_at)).toBe(NOW);
      expect(Number(row!.retry_count)).toBe(0);
    }
  });

  it("failed：没有保留策略证据的失败项不导入（返回 null）", () => {
    expect(
      buildLegacyDeliveryQueueRow({ queueName: "outbound", id: "f0", status: "failed", entry: { enqueuedAt: 1 }, now: NOW }),
    ).toBeNull();
  });

  it("failed：retainOnFailure 的失败项保留历史失败时间（failedAt > lastAttemptAt > enqueuedAt）", () => {
    const mk = (entry: Record<string, unknown>) =>
      buildLegacyDeliveryQueueRow({ queueName: "outbound", id: "f1", status: "failed", entry: { retainOnFailure: true, ...entry }, now: NOW });
    expect(Number(mk({ enqueuedAt: 10, lastAttemptAt: 20, failedAt: 30 })!.failed_at)).toBe(30);
    expect(Number(mk({ enqueuedAt: 10, lastAttemptAt: 20 })!.failed_at)).toBe(20);
    expect(Number(mk({ enqueuedAt: 10 })!.failed_at)).toBe(10);
    expect(mk({ enqueuedAt: 10 })!.status).toBe("failed");
  });

  it("行比对：同内容相等，bigint 与 number 视为相等，任一关键列不同即不等", () => {
    const base = buildLegacyDeliveryQueueRow({
      queueName: "outbound", id: "e3", status: "pending", entry: { enqueuedAt: 5, retryCount: 1 }, now: NOW,
    })!;
    expect(legacyDeliveryQueueRowsMatch({ ...base }, base)).toBe(true);
    expect(legacyDeliveryQueueRowsMatch({ ...base, retry_count: BigInt(Number(base.retry_count)) }, base)).toBe(true);
    expect(legacyDeliveryQueueRowsMatch({ ...base, retry_count: Number(base.retry_count) + 1 }, base)).toBe(false);
    expect(legacyDeliveryQueueRowsMatch({ ...base, status: "failed" }, base)).toBe(false);
    expect(legacyDeliveryQueueRowsMatch({ ...base, entry_json: "{}" }, base)).toBe(false);
  });
});

describe("媒体（media）", () => {
  const ID1 = "123e4567-e89b-12d3-a456-426614174000.png";
  const ID2 = "223e4567-e89b-12d3-a456-426614174000.jpg";
  const spool = () => path.join(stateDir, "delivery-queue-media");
  const spoolFile = (name: string, body = "bytes") => {
    fs.mkdirSync(spool(), { recursive: true });
    const file = path.join(spool(), name);
    fs.writeFileSync(file, body);
    return file;
  };

  it("只收录位于媒体 spool 目录内、文件名符合 UUID 规范的绝对路径，并去重", () => {
    const a = path.join(spool(), ID1);
    const b = path.join(spool(), ID2);
    const entry = {
      payloads: [
        { mediaUrl: a, mediaUrls: [b, a] },
        { mediaUrl: "https://example.com/x.png" },
        { mediaUrl: "relative/x.png" },
        { mediaUrl: path.join(stateDir, "elsewhere", ID1) },
        { mediaUrl: path.join(spool(), "nested", ID1) },
        { mediaUrl: path.join(spool(), "not-a-uuid.png") },
        { mediaUrl: "" },
        null,
      ],
      expectedMediaUrls: [b, 42],
    };
    expect(resolveLegacyDeliveryQueueMediaPaths(entry, stateDir).sort()).toEqual([a, b].sort());
  });

  it("entry 不是对象 / 没有 payloads → 空数组", () => {
    expect(resolveLegacyDeliveryQueueMediaPaths(null, stateDir)).toEqual([]);
    expect(resolveLegacyDeliveryQueueMediaPaths("x", stateDir)).toEqual([]);
    expect(resolveLegacyDeliveryQueueMediaPaths({ payloads: "x" }, stateDir)).toEqual([]);
  });

  it("备份：把 spool 文件复制到 <源文件>.media.migrated/<名>.<sha256>，返回可复核的身份", async () => {
    const file = spoolFile(ID1, "hello-media");
    const sourcePath = path.join(stateDir, "delivery-queue", "e1.json");
    const result = await preserveLegacyDeliveryQueueMedia({ mediaPaths: [file], sourcePath, stateDir });
    const sha = createHash("sha256").update("hello-media").digest("hex");
    expect(result.directory).toBe(`${sourcePath}.media.migrated`);
    expect(result.copies).toEqual([{ sourcePath: file, name: `${ID1}.${sha}`, sha256: sha, size: 11 }]);
    expect(fs.readFileSync(path.join(result.directory, `${ID1}.${sha}`), "utf8")).toBe("hello-media");
  });

  it("重复执行幂等：已记录的备份只复核，不依赖原 spool 文件还在（可能已被回收）", async () => {
    const file = spoolFile(ID1, "hello-media");
    const sourcePath = path.join(stateDir, "delivery-queue", "e2.json");
    const first = await preserveLegacyDeliveryQueueMedia({ mediaPaths: [file], sourcePath, stateDir });
    fs.rmSync(file);
    const second = await preserveLegacyDeliveryQueueMedia({
      mediaPaths: [file], previousBackups: first.copies, sourcePath, stateDir,
    });
    expect(second.copies).toEqual(first.copies);
  });

  it("备份被改动 → 报错，不会把被篡改的内容当作原件", async () => {
    const file = spoolFile(ID1, "hello-media");
    const sourcePath = path.join(stateDir, "delivery-queue", "e3.json");
    const first = await preserveLegacyDeliveryQueueMedia({ mediaPaths: [file], sourcePath, stateDir });
    const backupFile = path.join(first.directory, first.copies[0]!.name);
    fs.writeFileSync(backupFile, "tampered-bytes");
    await expect(
      preserveLegacyDeliveryQueueMedia({ mediaPaths: [file], previousBackups: first.copies, sourcePath, stateDir }),
    ).rejects.toThrow(/Queue media backup (size|content) changed/);
  });

  it("回执格式非法 → 报错（非数组 / 身份与文件名不符 / sha 非法 / 重复）", async () => {
    const file = spoolFile(ID1);
    const sourcePath = path.join(stateDir, "delivery-queue", "e4.json");
    const sha = "a".repeat(64);
    const good = { sourcePath: file, name: `${ID1}.${sha}`, sha256: sha, size: 1 };
    await expect(preserveLegacyDeliveryQueueMedia({ mediaPaths: [], previousBackups: "x", sourcePath, stateDir })).rejects.toThrow(
      "Invalid queue media backup receipt",
    );
    for (const bad of [
      { ...good, name: "wrong-name" },
      { ...good, sha256: "zz" },
      { ...good, size: -1 },
      { ...good, size: 1.5 },
      { ...good, sourcePath: 5 },
    ]) {
      await expect(preserveLegacyDeliveryQueueMedia({ mediaPaths: [], previousBackups: [bad], sourcePath, stateDir })).rejects.toThrow(
        "Invalid queue media backup identity",
      );
    }
    await expect(
      preserveLegacyDeliveryQueueMedia({ mediaPaths: [], previousBackups: [good, good], sourcePath, stateDir }),
    ).rejects.toThrow("Invalid queue media backup identity");
  });

  it("spool 里的符号链接 / 不存在的文件不会被备份（报错而不是跟随链接）", async () => {
    const outside = path.join(stateDir, "outside.bin");
    fs.writeFileSync(outside, "secret");
    fs.mkdirSync(spool(), { recursive: true });
    const link = path.join(spool(), ID1);
    fs.symlinkSync(outside, link);
    const sourcePath = path.join(stateDir, "delivery-queue", "e5.json");
    await expect(preserveLegacyDeliveryQueueMedia({ mediaPaths: [link], sourcePath, stateDir })).rejects.toThrow();
    await expect(
      preserveLegacyDeliveryQueueMedia({ mediaPaths: [path.join(spool(), ID2)], sourcePath, stateDir }),
    ).rejects.toThrow();
  });
});
