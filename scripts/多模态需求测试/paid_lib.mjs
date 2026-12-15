// 扣费测试公共函数：余额快照、任务/账本/流水查询、LTS 日志链。仅做 SELECT 与日志查询。
import { connect } from "./db.mjs";
import { queryLogs } from "./lts.mjs";

export const CN = process.env.NAVOS_REGION === "cn";
export const UID = CN ? "1915492724346936579" : "721689403383294373";
export const shard = (uid = UID) => Number(BigInt(uid) % 10n);

let _b, _v;
export async function backend() { return (_b ||= await connect("backend", CN ? "navos-mind-backend-test02" : "navos-mind-backend-test01")); }
export async function vip() { return (_v ||= await connect("vip", CN ? "navos-mind-vip-test02" : "navos-mind-vip-test01")); }
export async function closeAll() { for (const c of [_b, _v]) if (c) await c.end().catch(() => {}); _b = _v = null; }

/** 余额快照：有效批次剩余合计 + balance 表 amount + 批次明细 */
export async function balance(uid = UID) {
  const v = await vip();
  const i = shard(uid);
  const batches = await v.q(`SELECT id,total_amount,remaining_amount,expires_at,status FROM balance_batch_${i} WHERE uid = ? AND status = 1 ORDER BY id`, [uid]);
  const bal = await v.q(`SELECT amount,total_increment,total_decrement FROM balance_${i} WHERE uid = ? AND currency_id = 1`, [uid]);
  return { batchSum: batches.reduce((s, b) => s + Number(b.remaining_amount), 0), balanceAmount: bal[0] ? Number(bal[0].amount) : null, batches, at: new Date().toISOString() };
}

/** 余额变动流水（当月分表），按时间过滤 */
export async function balanceChanges(sinceIso, uid = UID) {
  const v = await vip();
  const i = shard(uid);
  const ym = new Date().toISOString().slice(0, 7).replace("-", "");
  const rows = await v.q(`SELECT * FROM balance_change_default_${ym}_${i} WHERE uid = ? AND create_time >= ? ORDER BY id`, [uid, sinceIso.replace("T", " ").slice(0, 19)]).catch((e) => [{ error: e.message.slice(0, 120) }]);
  return rows;
}

export async function findTask(marker, sinceIso) {
  const b = await backend();
  const rows = await b.q(`SELECT t.id,t.task_id,t.task_type,t.provider,t.status,t.inputs_json,t.result_json,t.error_json,t.started_at,t.finished_at,t.created_at,
    l.points_amount,l.billing_status,l.remaining_amount,l.metadata_json,l.deduct_union_id,l.refund_union_id,l.refund_attempt_count,l.last_error,l.deducted_at,l.refunded_at
    FROM creative_generation_tasks t LEFT JOIN creative_billing_ledger l ON l.task_id = t.task_id
    WHERE t.user_id = ? AND t.created_at >= ? AND t.inputs_json LIKE ? ORDER BY t.id DESC LIMIT 5`, [UID, sinceIso.replace("T", " ").slice(0, 19), `%${marker}%`]);
  return rows;
}
export async function taskById(taskId) {
  const b = await backend();
  return (await b.q(`SELECT t.*, l.points_amount,l.billing_status,l.remaining_amount,l.metadata_json,l.deduct_union_id,l.refund_union_id,l.refund_attempt_count,l.last_error,l.deducted_at,l.refunded_at
    FROM creative_generation_tasks t LEFT JOIN creative_billing_ledger l ON l.task_id = t.task_id WHERE t.task_id = ?`, [taskId]))[0];
}

/** LTS：按关键字查日志（时间升序），返回纯文本行 */
export async function logs(keywords, startMs, endMs = Date.now(), limit = 200) {
  if (CN) return []; // 国内测试环境没有接华为云日志
  const g = process.env.LTS_GROUP_ID, s = process.env.LTS_TOPIC_ID;
  const r = await queryLogs(g, s, { start: startMs, end: endMs, keywords, limit, desc: false });
  return (r.json.logs || []).map((l) => l.content.replace(/<\/?HighLightTag>/g, ""));
}
export const j = (x) => (typeof x === "string" ? (() => { try { return JSON.parse(x); } catch { return x; } })() : x);
