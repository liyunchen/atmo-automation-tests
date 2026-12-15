// 打印 L2 dev 套件将要执行的开发测试清单（只读）。
//   node scripts/dev-tests-manifest.mjs [--since 2026-08-20] [--json] [--files]
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { collectMindDevTests, collectServerDevTests, DEFAULT_SINCE } from "./lib/dev-tests.mjs";

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const since = args.includes("--since") ? args[args.indexOf("--since") + 1] : (process.env.NAVOS_DEV_TESTS_SINCE || DEFAULT_SINCE);
const workspace = fileURLToPath(new URL("../../../../", import.meta.url));
const mindRepo = resolve(process.env.NAVOS_MIND_REPO?.trim() || resolve(workspace, "代码/navos-mind"));
const serverRepo = resolve(process.env.NAVOS_MIND_SERVER_REPO?.trim() || resolve(workspace, "代码/navos-mind-server"));

const mind = collectMindDevTests({ repo: mindRepo, since });
const server = collectServerDevTests({ repo: serverRepo, since });
const summary = {
  since,
  mind: { web: mind.web.length, navos: mind.navos.length, core: mind.core.length, excluded: mind.excluded },
  server: { py: server.py.length, go: server.go.length, skillAdmin: server.skillAdmin.length },
};
if (flag("--json")) console.log(JSON.stringify(flag("--files") ? { summary, mind, server } : summary, null, 2));
else {
  console.log(`起点 ${since} 之后新增/修改的仓内测试：`);
  console.log(`  navos-mind  dev-mind-web=${mind.web.length}  dev-mind-navos=${mind.navos.length}  dev-mind-core=${mind.core.length}  （排除 extensions_bak=${mind.excluded.extensions_bak} live/e2e=${mind.excluded.live_e2e} 不支持=${mind.excluded.unsupported}）`);
  console.log(`  server      dev-server-py=${server.py.length}  dev-server-go=${server.go.length}  未接入：skill-admin=${server.skillAdmin.length}（需单独安装依赖）`);
  if (flag("--files")) for (const [k, v] of Object.entries({ web: mind.web, navos: mind.navos, core: mind.core, py: server.py })) console.log(`\n[${k}]\n${v.join("\n")}`);
}
