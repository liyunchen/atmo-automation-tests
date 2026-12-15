/**
 * 开发随需求/修复一起提交的「仓内测试」清单（L2 dev 套件的数据源）。
 *
 * 为什么需要：L2 原先只固定接入 12 个测试文件（2026-08 一次性挑选），之后开发新增/修改的测试没人接，
 * 08-20 以来 navos-mind 动过 ~240 个、后端 ~250 个测试文件，实际被执行的是 0。
 * 做法：不手工挑文件，直接从 git 历史取「起点日期之后新增或修改、且在目标 commit 仍存在」的测试文件，按运行方式分组。
 *
 * 起点日期：NAVOS_DEV_TESTS_SINCE（默认 2026-08-20，即上一次有真测记录的日期）。
 * 只读：仅调用 git log / ls-tree。
 * 注意用 --since-as-filter 而不是 --since：后者遇到「连续较旧提交」会提前终止遍历，非单调的合并历史上结果会随
 * commit-graph 是否更新而漂移（实测同一 HEAD 先后得到 756 / 769 个提交），前者逐提交过滤、结果确定。
 */
import { spawnSync } from "node:child_process";

export const DEFAULT_SINCE = "2026-08-20";

function git(repo, args) {
  const result = spawnSync("git", ["-C", repo, ...args], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")} 失败：${result.stderr}`);
  return result.stdout;
}

/** 起点之后新增/修改（非 merge）且在 commit 仍存在的文件，按 pattern 过滤 */
export function collectChangedFiles({ repo, commit = "HEAD", since = process.env.NAVOS_DEV_TESTS_SINCE || DEFAULT_SINCE, pattern }) {
  const touched = new Set(
    git(repo, ["log", commit, `--since-as-filter=${since}`, "--no-merges", "--diff-filter=AMR", "--name-only", "--format="])
      .split("\n").map((line) => line.trim()).filter(Boolean),
  );
  const existing = new Set(git(repo, ["ls-tree", "-r", "--name-only", commit]).split("\n").filter(Boolean));
  return [...touched].filter((file) => existing.has(file) && pattern.test(file)).sort();
}

// 需要线上环境 / 真实服务的测试不进 dev 套件
const LIVE = /\.(live|e2e)\.test\.[tj]sx?$/;

/** navos-mind：按运行方式拆成 web / navos 子工程 与 根工程路由（pnpm test 的 test-projects 路由） */
export function collectMindDevTests(opts) {
  const all = collectChangedFiles({ ...opts, pattern: /\.test\.[tj]sx?$/ });
  const out = { web: [], navos: [], core: [], excluded: { extensions_bak: 0, live_e2e: 0, unsupported: 0 } };
  for (const file of all) {
    if (file.startsWith("extensions_bak/")) { out.excluded.extensions_bak += 1; continue; }
    if (LIVE.test(file)) { out.excluded.live_e2e += 1; continue; }
    // apps/web、apps/navos 各自的 vitest.config 只收 src/**/*.test.ts
    if (file.startsWith("apps/web/")) {
      if (/^apps\/web\/src\/.*\.test\.ts$/.test(file)) out.web.push(file.slice("apps/web/".length)); else out.excluded.unsupported += 1;
    } else if (file.startsWith("apps/navos/")) {
      if (/^apps\/navos\/src\/.*\.test\.ts$/.test(file)) out.navos.push(file.slice("apps/navos/".length)); else out.excluded.unsupported += 1;
    } else if (file.startsWith("apps/")) {
      out.excluded.unsupported += 1;
    } else {
      out.core.push(file);
    }
  }
  return out;
}

/** navos-mind-server：pytest 用例可直接跑；Go / skill-admin 需要额外工具链，只统计不执行 */
export function collectServerDevTests(opts) {
  const py = collectChangedFiles({ ...opts, pattern: /^backend\/tests\/.*\btest_[^/]+\.py$/ });
  const go = collectChangedFiles({ ...opts, pattern: /_test\.go$/ });
  const skillAdmin = collectChangedFiles({ ...opts, pattern: /^skill-admin\/.*\.test\.tsx?$/ });
  return { py, go, skillAdmin };
}
