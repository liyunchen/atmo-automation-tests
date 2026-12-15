// 把 .dev-tests/logs/*.log 里的 L2 dev 套件失败整理成「待开发确认」清单（Markdown）。
//   node scripts/dev-tests-triage.mjs [输出路径]
// 分类只是按错误签名做的「初判」，不是根因结论：ENV=缺环境/构建期注入/外部依赖，ROT=测试与代码不同步的迹象，UNKNOWN=需看用例。
import { existsSync, readFileSync, writeFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const logDir = ".dev-tests/logs";
const overridesPath = fileURLToPath(new URL("./dev-tests-triage.overrides.json", import.meta.url));
const overrides = existsSync(overridesPath) ? JSON.parse(readFileSync(overridesPath, "utf8")) : {};
const out = process.argv[2] || "L2-dev套件失败清单.md";
const strip = (text) => text.replace(/\x1B\[[0-9;]*m/g, "").replace(/\/(?:private\/)?var\/folders\/[^\s'")]*?navos(?:-srv|-go)?-wt-[A-Za-z0-9-]+/g, "<WT>");

const RULES = [
  [/Cannot find module '\.\/locales\/.*\.json'/, "ENV", "i18n 文案 JSON 不在 git（本地文案层移除后由远端/构建产物提供）"],
  [/__REGION__ is not defined/, "ENV", "构建期 define（electron-vite）未注入到 vitest"],
  [/resourcemgr-\d+\.t\.iweikan\.cn|rm\/mysql\/new/, "ENV", "测试要向内网资源管理服务申请 MySQL，本机不可达"],
  [/CERTIFICATE_VERIFY_FAILED|UnknownIssuer|self-signed/, "ENV", "出站 HTTPS 被代理/自签证书拦截"],
  [/window is not defined|document is not defined/, "ENV", "用例需要 DOM 环境（jsdom/happy-dom），子工程 vitest 配置是 node 环境"],
  [/Cannot find package '[^']+' imported from/, "ENV", "依赖未安装"],
  [/\[setup failed\]/, "ENV", "go test setup 失败（依赖/模块解析）"],
  [/No such file or directory: '.*<WT>\/.*\.py'|FileNotFoundError.*<WT>/, "ROT", "测试读取的源文件在目标 commit 已不存在（模块被改名/删除）"],
  [/app\.isReady is not a function|is not a function/, "ROT", "mock 与被测代码实际调用的 API 不同步"],
  [/KeyError: '|AttributeError: module .* has no attribute/, "ROT", "测试引用的 provider/属性在当前代码中不存在，疑似目录结构已调整"],
  [/Cannot read properties of undefined \(reading 'value'\)/, "ROT", "computed 里读取 messages/locale 为 undefined，与「i18n 本地文案层移除」相关，疑似测试未随重构同步 mock"],
  [/Cannot find module '\/@fs/, "UNKNOWN", "vitest 无法加载测试文件本身（路径解析异常）"],
];
const classify = (text) => { for (const [re, kind, why] of RULES) if (re.test(text)) return { kind, why }; return { kind: "UNKNOWN", why: "需看用例与断言" }; };

function parseVitest(log) {
  const lines = strip(log).split("\n");
  const byFile = new Map();
  for (let i = 0; i < lines.length; i += 1) {
    const m = /^ FAIL +(?:\|[^|]+\| )?(\S+\.test\.[tj]sx?)(?: > (.*))?$/.exec(lines[i]);
    if (!m) continue;
    let err = "";
    for (let j = i + 1; j < Math.min(lines.length, i + 8); j += 1) {
      if (/^(\w*Error|AssertionError|Error)[:\s]/.test(lines[j].trim()) || /^\s*(AssertionError|TypeError|ReferenceError|Error):/.test(lines[j])) { err = lines[j].trim(); break; }
    }
    const entry = byFile.get(m[1]) ?? { file: m[1], cases: 0, errs: new Map() };
    entry.cases += 1;
    entry.errs.set(err || "(无错误行)", (entry.errs.get(err || "(无错误行)") ?? 0) + 1);
    byFile.set(m[1], entry);
  }
  return [...byFile.values()].map((e) => ({ file: e.file, count: e.cases, sample: [...e.errs.entries()].sort((a, b) => b[1] - a[1])[0][0] }));
}

function parsePytest(log) {
  const text = strip(log);
  const failed = [...text.matchAll(/^FAILED (\S+?)::(\S+)/gm)].map((m) => ({ file: m[1], name: m[2] }));
  const byFile = new Map();
  for (const f of failed) {
    const fn = f.name.split("::").pop().replace(/\[.*$/, "");
    const block = new RegExp(`_{3,} [^\\n]*${fn.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[^\\n]* _{3,}\\n([\\s\\S]*?)(?=\\n_{3,} |\\n={3,} )`).exec(text);
    const err = block ? (/^E {3,}(.+)$/m.exec(block[1])?.[1] ?? "").trim() : "";
    const entry = byFile.get(f.file) ?? { file: f.file, count: 0, errs: new Map() };
    entry.count += 1;
    entry.errs.set(err || "(无错误行)", (entry.errs.get(err || "(无错误行)") ?? 0) + 1);
    byFile.set(f.file, entry);
  }
  return [...byFile.values()].map((e) => ({ file: e.file, count: e.count, sample: [...e.errs.entries()].sort((a, b) => b[1] - a[1])[0][0] }));
}

function parseGo(log) {
  const text = strip(log);
  const pkgs = new Map();
  for (const m of text.matchAll(/^FAIL\t(\S+)(?:\t[\d.]+s| \[setup failed\])?/gm)) pkgs.set(m[1], { file: m[1].replace(/^aix\.zhhainiao\.com\//, ""), count: 0, sample: "" });
  for (const m of text.matchAll(/^--- FAIL: (\S+)/gm)) {
    // 归属到其后第一个 FAIL 包
    const after = text.slice(m.index);
    const pkg = /^FAIL\t(\S+)/m.exec(after)?.[1];
    if (pkg && pkgs.has(pkg)) { const e = pkgs.get(pkg); e.count += 1; e.sample = e.sample || `--- FAIL: ${m[1]}`; }
  }
  const panic = /^panic: (.*)$/m.exec(text)?.[1];
  for (const e of pkgs.values()) if (!e.sample && panic) e.sample = `panic: ${panic.slice(0, 140)}`;
  for (const e of pkgs.values()) if (!e.sample) e.sample = "(包级失败，见日志)";
  return [...pkgs.values()];
}

const suites = [
  ["dev-mind-core", "navos-mind 根工程（test-projects 路由）", parseVitest],
  ["dev-mind-web", "navos-mind apps/web", parseVitest],
  ["dev-mind-navos", "navos-mind apps/navos", parseVitest],
  ["dev-server-py", "navos-mind-server backend (pytest)", parsePytest],
  ["dev-server-go", "navos-mind-server Go", parseGo],
];

const md = [];
md.push("# L2 dev 套件失败清单（待开发确认）\n");
md.push(`> 生成：\`node scripts/dev-tests-triage.mjs\`，数据来自 \`${logDir}/*.log\`。起点日期 ${process.env.NAVOS_DEV_TESTS_SINCE || "2026-08-20"}，只统计该日期之后开发新增/修改的仓内测试。`);
md.push("> **结论列**：「✅已核实」=本机复现并有 git/运行证据（见 `scripts/dev-tests-triage.overrides.json`）；「（初判）」=仅按错误签名猜测，不是根因。ENV=缺环境/测试基建（不是产品缺陷）；ROT=测试与被测代码不同步（测试过期）；PRICE=价格口径需产品确认；UNKNOWN=线索不足，需开发确认。");
md.push("> 在开发确认前，这些失败**不计为产品缺陷，也不计为通过**。\n");
const totals = {};
for (const [name, title, parse] of suites) {
  const path = join(logDir, `${name}.log`);
  if (!existsSync(path)) { md.push(`## ${name}（${title}）\n\n未找到日志，未执行。\n`); continue; }
  const rows = parse(readFileSync(path, "utf8")).map((r) => {
    const o = overrides[r.file];
    return o && o.kind && o.why !== "（占位，未核实）"
      ? { ...r, kind: o.kind, why: o.why, suggest: o.suggest ?? "", verified: Boolean(o.verified) }
      : { ...r, ...classify(strip(`${r.sample} ${r.file}`)), suggest: "", verified: false };
  });
  rows.sort((a, b) => b.count - a.count);
  for (const r of rows) {
    const key = `${r.kind}${r.verified ? "·已核实" : "·初判"}`;
    totals[key] = (totals[key] ?? 0) + r.count;
  }
  const sum = [...strip(readFileSync(path, "utf8")).matchAll(/^\s*Tests\s+(.*)$/gm)].map((m) => m[1]).join(" ; ") || (/=+ (.*?) in [\d.]+s/.exec(readFileSync(path, "utf8"))?.[1] ?? "");
  md.push(`## ${name}（${title}）\n`);
  md.push(`运行汇总：${sum || "见日志"}；失败文件/包 ${rows.length} 个。\n`);
  md.push("| 失败数 | 文件 / 包 | 结论 | 依据与证据 | 建议 |");
  md.push("|---:|---|---|---|---|");
  const esc = (t) => String(t).replace(/\|/g, "\\|").replace(/\n/g, " ");
  for (const r of rows) md.push(`| ${r.count} | \`${r.file}\` | ${r.kind}${r.verified ? " ✅已核实" : "（初判）"} | ${esc(r.verified ? r.why : `${r.why}；首个错误：${String(r.sample).slice(0, 120)}`)} | ${esc(r.suggest)} |`);
  md.push("");
}
md.push("## 初判汇总（按失败用例数）\n");
md.push(Object.entries(totals).map(([k, v]) => `- ${k}: ${v}`).join("\n") + "\n");
writeFileSync(out, md.join("\n"));
console.log(`已写入 ${out}`, totals);
