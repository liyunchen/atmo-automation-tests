// 对比 .sync-openclaw/{web,navos}-{base,tip}.json（vitest JSON 报告），输出逐用例回归/新增/修复统计。
//   node scripts/sync-compare.mjs [.sync-openclaw] [--list]
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const dir = process.argv[2] && !process.argv[2].startsWith("--") ? process.argv[2] : ".sync-openclaw";
const list = process.argv.includes("--list");

function load(path) {
  const json = JSON.parse(readFileSync(path, "utf8"));
  const map = new Map();
  for (const file of json.testResults ?? []) {
    const rel = file.name.replace(/^.*\/apps\/(?:web|navos)\//, "");
    const asserts = file.assertionResults ?? [];
    if (asserts.length === 0 && file.status === "failed") {
      map.set(`${rel} :: <文件加载失败>`, { status: "failed", msg: String(file.message ?? "").split("\n")[0].slice(0, 160) });
      continue;
    }
    for (const a of asserts) {
      // base 与 tip 的 apps/web 用的 vitest 大版本不同（4.x vs 5.x），JSON 里标题的引号处理不一致，比较前统一去掉引号
      const key = `${rel} :: ${[...(a.ancestorTitles ?? []), a.title].join(" > ").replace(/['"`]/g, "")}`;
      map.set(key, { status: a.status, msg: (a.failureMessages?.[0] ?? "").split("\n")[0].slice(0, 160) });
    }
  }
  return map;
}

const out = { apps: {} };
for (const app of ["web", "navos"]) {
  const b = join(dir, `${app}-base.json`), t = join(dir, `${app}-tip.json`);
  if (!existsSync(b) || !existsSync(t)) { out.apps[app] = { error: "缺少 JSON 报告（该组未执行或被 BLOCKED）" }; continue; }
  const base = load(b), tip = load(t);
  const res = { base: { total: base.size }, tip: { total: tip.size }, regressed: [], fixed: [], added_failed: [], added_passed: 0, removed: 0, still_failed: 0 };
  const count = (m, s) => [...m.values()].filter((v) => v.status === s).length;
  res.base.passed = count(base, "passed"); res.base.failed = count(base, "failed");
  res.tip.passed = count(tip, "passed"); res.tip.failed = count(tip, "failed");
  const fileOf = (k) => k.split(" :: ")[0];
  const baseFailedByFile = new Map();
  for (const [k, v] of base) if (v.status === "failed") baseFailedByFile.set(fileOf(k), (baseFailedByFile.get(fileOf(k)) ?? 0) + 1);
  for (const [k, v] of tip) {
    const o = base.get(k);
    if (!o) {
      if (v.status === "failed") res.added_failed.push({ k, msg: v.msg, sameFileFailedOnBase: (baseFailedByFile.get(fileOf(k)) ?? 0) > 0 });
      else if (v.status === "passed") res.added_passed += 1;
      continue;
    }
    if (o.status === "passed" && v.status === "failed") res.regressed.push({ k, msg: v.msg });
    else if (o.status === "failed" && v.status === "passed") res.fixed.push({ k });
    else if (o.status === "failed" && v.status === "failed") res.still_failed += 1;
  }
  for (const k of base.keys()) if (!tip.has(k)) res.removed += 1;
  out.apps[app] = res;
}
writeFileSync(join(dir, "compare.json"), JSON.stringify(out, null, 2));
for (const [app, r] of Object.entries(out.apps)) {
  if (r.error) { console.log(`${app}: ${r.error}`); continue; }
  console.log(`${app}: base ${r.base.passed}✓/${r.base.failed}✗ (共${r.base.total}) → tip ${r.tip.passed}✓/${r.tip.failed}✗ (共${r.tip.total}) | 新增失败(回归) ${r.regressed.length} | 新增用例失败 ${r.added_failed.length}（其中同文件在 base 也失败 ${r.added_failed.filter((x) => x.sameFileFailedOnBase).length}） | 已修复 ${r.fixed.length} | 两边都失败 ${r.still_failed} | 新增通过 ${r.added_passed} | 消失 ${r.removed}`);
  if (list) {
    for (const x of r.regressed) console.log(`  [回归] ${x.k}\n         ${x.msg}`);
    for (const x of r.added_failed) console.log(`  [${x.sameFileFailedOnBase ? "同文件base也失败(多为改名)" : "新用例失败"}] ${x.k}\n         ${x.msg}`);
  }
}
