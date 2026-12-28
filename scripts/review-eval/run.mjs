// In a dedicated checkout, from the root: node scripts/review-eval/run.mjs
// Each Vitest file gets an isolated mock so all importers see one version.
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { cases, challenge, history } from "./cases.mjs";

const args = new Set(process.argv.slice(2));
for (const arg of args) {
  if (!["--baseline", "--challenge", "--history"].includes(arg))
    throw Error("Unknown option " + arg);
}
if (args.has("--history") && args.has("--challenge"))
  throw Error("Select one set of edits per run");
const selected = args.has("--history")
  ? history
  : args.has("--challenge")
    ? challenge
    : cases;

const ui = fileURLToPath(new URL("../../packages/ui/", import.meta.url));
const lib = join(ui, "src", "lib");
const tag = "replay-" + randomUUID();
const report = join(ui, tag + ".json");
const read = (path) =>
  readFileSync(join(lib, path), "utf8").replaceAll("\r", "");
const created = [];
const rows = [];
function save(file, text) {
  const path = join(lib, file);
  writeFileSync(path, text, { flag: "wx" });
  created.push(path);
}
function generate(name, edits) {
  const source = read(name + ".ts");
  const original = read(name + ".test.ts");
  const vi = /\bvi\b/.test(original) ? "" : 'import { vi } from "vitest";\n';
  const extra = args.has("--baseline")
    ? ""
    : 'import "./studyContracts.test";\n';
  for (const [label, from, to] of [["clean"], ...edits]) {
    const id = tag + "-" + name + "-" + label;
    if (from && source.split(from).length !== 2) {
      throw Error("Ambiguous or obsolete edit: " + name + "/" + label);
    }
    const patch = from ? source.replace(from, () => to) : source;
    save(id + ".ts", patch);
    const mock = 'vi.mock("./' + name + '", () => import("./' + id + '"));';
    const file = id + ".test.ts";
    save(file, vi + mock + "\n" + original + "\n" + extra);
    rows.push({ name, label, file });
  }
}
function collect() {
  const data = JSON.parse(readFileSync(report, "utf8"));
  if (data.numRuntimeErrorTestSuites || data.unhandledErrors?.length)
    throw Error("Vitest runtime error");
  const counts = new Map();
  const results = [];
  for (const { name, label, file } of rows) {
    const suite = data.testResults.find((s) => s.name.endsWith(file));
    const checks = suite?.assertionResults ?? [];
    const bad = checks.filter((c) => c.status === "failed");
    const good = checks.filter((c) => c.status === "passed");
    const n = good.length + bad.length;
    if (label === "clean") counts.set(name, n);
    if (
      !n ||
      n !== counts.get(name) ||
      (!bad.length && suite.status !== "passed")
    )
      throw Error(file + ": incomplete");
    if (
      bad.some((c) =>
        /timed out|STACK_TRACE_ERROR/i.test(c.failureMessages.join(" ")),
      )
    )
      throw Error(file + ": inconclusive failure");
    const control = label === "control" || label === "clean";
    if (control && bad.length) throw Error(file + ": false alarm");
    const failed = bad.map((c) => c.fullName);
    const old = failed.some((s) => !s.includes("Study contracts"));
    const added = failed.some((s) => s.includes("Study contracts"));
    results.push({ name, label, n, control, old, added, failed });
  }
  return results;
}
try {
  for (const [name, edits] of Object.entries(selected)) generate(name, edits);
  const result = spawnSync(
    process.execPath,
    [
      join(ui, "node_modules", "vitest", "vitest.mjs"),
      "run",
      tag,
      "--minWorkers=1",
      "--maxWorkers=2",
      "--reporter=json",
      "--outputFile=" + report,
    ],
    { cwd: ui, windowsHide: true, encoding: "utf8" },
  );
  if (result.error || ![0, 1].includes(result.status) || !existsSync(report)) {
    throw result.error ?? Error(result.stderr || result.stdout);
  }
  const results = collect();
  const detected = results.filter((r) => r.old || r.added);
  if ((result.status === 1) !== detected.length > 0)
    throw Error("Unexpected Vitest exit status");
  console.log(JSON.stringify(results, null, 2));
} finally {
  for (const file of created) unlinkSync(file);
  if (existsSync(report)) unlinkSync(report);
}
