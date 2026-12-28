import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import test from "node:test";
import assert from "node:assert/strict";
import ts from "typescript";

// QA entries are outside the production tsconfig. Check them before browser
// workers have to wait on a page that cannot evaluate its module.
test("QA modules have unique bindings and valid initialization order", () => {
  const root = new URL("../qa/", import.meta.url);
  const files = readdirSync(root)
    .filter((name) => /\.tsx?$/.test(name))
    .map((name) => fileURLToPath(new URL(name, root)));
  assert.ok(files.length > 0);
  const program = ts.createProgram(files, {
    noResolve: true,
    noLib: true,
    noEmit: true,
    jsx: ts.JsxEmit.ReactJSX,
    target: ts.ScriptTarget.Latest,
  });
  const errors = new Set([1117, 2300, 2393, 2440, 2448, 2451, 2454]);
  const issues = [
    ...program.getSyntacticDiagnostics(),
    ...program.getSemanticDiagnostics().filter((d) => errors.has(d.code)),
  ];
  assert.equal(
    ts.formatDiagnostics(issues, {
      getCanonicalFileName: (name) => name,
      getCurrentDirectory: () => process.cwd(),
      getNewLine: () => "\n",
    }),
    "",
  );
});
