import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { extname, join, relative } from "node:path";

const root = process.cwd();
const ignored = new Set(["node_modules", ".git", "coverage", "test-results", "playwright-report"]);
const extensions = new Set([".ts", ".js", ".mjs", ".json", ".md"]);
const patterns = [
  ["Stripe secret key", /sk_(?:test|live)_[A-Za-z0-9]{16,}/],
  ["Stripe publishable key", /pk_(?:test|live)_[A-Za-z0-9]{16,}/],
  ["API token fallback", /NAVOS_API_TOKEN\s*\?\?\s*["'][^"']+["']/],
  ["Stripe key fallback", /NAVOS_STRIPE_(?:SK|PK)\s*\?\?\s*["'][^"']+["']/],
];
const findings = [];
const warnings = [];
function walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (ignored.has(entry.name) || entry.name === "package-lock.json") continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walk(full);
    else if (extensions.has(extname(entry.name))) {
      const text = readFileSync(full, "utf8");
      for (const [name, pattern] of patterns) if (pattern.test(text)) findings.push(`${relative(root, full)}: ${name}`);
    }
  }
}
walk(root);
for (const name of [".env", ".env.local", ".env.test", ".env.production"]) {
  const file = join(root, name);
  if (existsSync(file) && statSync(file).size > 0) warnings.push(`${name}: local ignored env file exists`);
}
if (warnings.length) console.warn("[security-scan] WARN\n" + warnings.map((x) => `- ${x}`).join("\n"));
if (findings.length) {
  console.error("[security-scan] FAILED\n" + findings.map((x) => `- ${x}`).join("\n"));
  process.exit(1);
}
console.log("[security-scan] PASS: working tree contains no recognized embedded credentials.");