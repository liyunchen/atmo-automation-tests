import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";

const root = process.cwd();
const specs = join(root, "specs");
const findings = [];
const testCall = /^(it|test|live|confirm|faulty|recon|conditionalIt)(\.|\(|$)/;
function visitFile(file) {
  const text = readFileSync(file, "utf8");
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  function visit(node) {
    if (ts.isCallExpression(node) && testCall.test(node.expression.getText(source))) {
      const fn = node.arguments.at(-1);
      if (fn && (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) && ts.isBlock(fn.body) && fn.body.statements.length === 0) {
        const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
        findings.push(`${relative(root, file)}:${line}`);
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
}
for (const name of readdirSync(specs, { recursive: true })) if (String(name).endsWith(".spec.ts")) visitFile(join(specs, String(name)));
if (findings.length) {
  console.error("[empty-test-scan] FAILED: use it.todo instead of an empty/comment-only callback\n" + findings.map((x) => `- ${x}`).join("\n"));
  process.exit(1);
}
console.log("[empty-test-scan] PASS: no empty/comment-only test callbacks.");