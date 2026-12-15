// 事后补采证据：node scripts/collect.mjs <planId> <task_id> <提交UTC时间> <提交前界面余额>
import fs from "node:fs";
import { taskById, logs, closeAll, j } from "./paid_lib.mjs";
import { ROOT, RES } from "./paths.mjs";
const [id, taskId, sub, ui0] = process.argv.slice(2);
const plan = JSON.parse(fs.readFileSync(RES + "paid-plan.json", "utf8")).find((x) => x.id === id);
const t = await taskById(taskId);
const start = Date.parse(sub) - 60e3;
const set = new Set();
for (const k of [taskId, `PT-${id}`]) for (const kw of [k, "settle", "refund"].slice(0, k === taskId ? 3 : 1)) for (const l of await logs(kw === k ? k : `${taskId} ${kw}`, start, Date.now(), 1000).catch(() => [])) set.add(l);
const chain = [...set].sort().filter((l) => !/lock_busy|http_logging|OPTIONS/.test(l));
const meta = j(t.metadata_json) || {};
const ev = { id, item: plan, 任务: { task_id: t.task_id, task_type: t.task_type, provider: t.provider, status: t.status, started_at: t.started_at, finished_at: t.finished_at }, 账本: { points_amount: t.points_amount, billing_status: t.billing_status, remaining_amount: t.remaining_amount, deduct_union_id: t.deduct_union_id, refund_union_id: t.refund_union_id, metadata: meta }, 请求参数_inputs_json: j(t.inputs_json), 结果_result_json: j(t.result_json), 界面提交前余额: Number(ui0), 日志条数: chain.length, 日志: chain.slice(0, 300) };
fs.mkdirSync(RES + "paid-results", { recursive: true });
fs.writeFileSync(`${RES}paid-results/${id}.json`, JSON.stringify(ev, null, 1));
const kinds = ["balance_check.succeeded", "deduct.succeeded", "task.create.accepted", "openpower.create.submitted", "settle", "refund", "actual"];
console.log(JSON.stringify({ 日志条数: chain.length, 命中: Object.fromEntries(kinds.map((k) => [k, chain.filter((l) => l.includes(k)).length])) }));
for (const l of chain.filter((l) => /settle|refund|actual_points|succeeded|completed/i.test(l)).slice(0, 8)) console.log(l.replace(/\s+/g, " ").slice(0, 300));
await closeAll();
