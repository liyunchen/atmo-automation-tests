// 对日志标志缺失的证据重新检索 LTS（日志有延迟），更新日志标志与日志行。
import fs from "node:fs";
import { logs } from "./paid_lib.mjs";
import { ROOT, RES } from "./paths.mjs";
const files = fs.readdirSync(RES + "paid-results").filter((f) => /^[A-Z0-9-]+\.json$/.test(f) && !f.includes("blocked"));
let fixed = 0, still = [];
for (const f of files) {
  const p = RES + "paid-results/" + f; let d; try { d = JSON.parse(fs.readFileSync(p, "utf8")); } catch { continue; }
  if (!d.账本 || !d.任务) continue;
  const fl = d.日志标志 || {};
  if (fl.reserve && fl.create) continue;
  const tid = d.任务.task_id; const t0 = Date.parse((d.任务.started_at || "").replace(" ", "T") + "Z") || Date.now() - 6 * 3600e3;
  const set = new Set(d.日志 || []);
  for (const k of [tid, `PT-${d.id}`]) for (const l of await logs(k, t0 - 120e3, t0 + 20 * 60e3, 1000).catch(() => [])) set.add(l);
  const chain = [...set].sort().filter((l) => !/lock_busy|http_logging|OPTIONS/.test(l));
  const nf = { reserve: chain.some((l) => /reserve|deduct|预扣/i.test(l)), create: chain.some((l) => /create_task|creative\.api\.create|navos-video-generation|generation|task\.create/i.test(l)), settle: chain.some((l) => /settle|actual|结算/i.test(l)), refund: chain.some((l) => /refund|退款/i.test(l)), error: chain.filter((l) => / ERROR | WARNING /.test(l)).length };
  d.日志标志 = nf; d.日志 = chain.slice(0, 300); d.日志条数 = chain.length;
  fs.writeFileSync(p, JSON.stringify(d, null, 1));
  if (nf.reserve && nf.create) fixed++; else still.push(d.id);
}
console.log("补查后恢复", fixed, "仍缺失", still.join(","));
