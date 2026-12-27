import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join, resolve, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { isMain } from "./is-main.mjs";
import { context } from "./repair-context.mjs";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const usage = [
  "pnpm repair context <target-file> <identifier>",
  "pnpm repair before <test-file> <bug-title> <guard-title>",
  "pnpm repair after  <test-file> <bug-title> <guard-title> <baseline>",
  "See docs/repair.md. Titles are unique literal parts of test names.",
].join("\n");

function select(tests, title) {
  const hits = tests.filter((t) => t.fullName.includes(title));
  if (!title.trim() || hits.length !== 1) {
    throw Error("Expected one test matching " + JSON.stringify(title));
  }
  return hits[0];
}

// Compare the same two observations on the same test source. This token
// detects accidental test drift. It is not proof of a prior run.
export function evaluate(report, exit, file, source, bug, guard, baseline) {
  const suites = report.testResults;
  if (suites.length !== 1 || resolve(suites[0].name) !== resolve(ROOT, file)) {
    throw Error("Expected a single result for " + file);
  }
  const tests = suites[0].assertionResults;
  const repro = select(tests, bug);
  const neighbor = select(tests, guard);
  if (neighbor === repro) throw Error("Choose two different tests");
  const id = createHash("sha256")
    .update(JSON.stringify([file, source, repro.fullName, neighbor.fullName]))
    .digest("hex")
    .slice(0, 16);
  const summary = [
    file,
    "Reproduction " + repro.status + " — " + repro.fullName,
    "Compatibility " + neighbor.status + " — " + neighbor.fullName,
  ];
  const failures = tests.filter((t) => t.status === "failed");
  if (baseline !== undefined && baseline !== id) {
    throw Error("The baseline does not match this file and test pair");
  }
  if (neighbor.status !== "passed") {
    throw Error(summary.join("\n") + "\nCompatibility must stay green");
  }
  if (baseline === undefined) {
    const messages = repro.failureMessages ?? [];
    if (
      exit !== 1 ||
      report.success !== false ||
      failures.length !== 1 ||
      failures[0] !== repro ||
      messages.length !== 1 ||
      !messages[0].startsWith("AssertionError:")
    ) {
      throw Error(
        summary.join("\n") +
          "\nExpected only the reproduction to fail with an assertion",
      );
    }
    summary.push(messages[0].split(/\r?\n/)[0], "Baseline: " + id);
  } else if (
    exit !== 0 ||
    !report.success ||
    failures.length ||
    repro.status !== "passed"
  ) {
    throw Error(summary.join("\n") + "\nExpected a clean run");
  }
  return summary.join("\n");
}

export function run(args) {
  if (args.length === 0 || args[0] === "--help") return usage;
  const [phase, input, bug, guard, baseline] = args;
  if ({ context: 3, before: 4, after: 5 }[phase] !== args.length) {
    throw Error(usage);
  }
  const path = resolve(ROOT, input);
  const rel = relative(ROOT, realpathSync(path));
  const file = rel.split(sep).join("/");
  if (isAbsolute(rel) || file.startsWith("../") || !statSync(path).isFile()) {
    throw Error("Provide a file in this checkout");
  }
  if (phase === "context") return context(ROOT, file, bug);

  const match = /^(apps\/[\w-]+|packages\/[\w-]+)\/(src\/.+\.test\.tsx?)$/.exec(
    file,
  );
  if (!match) throw Error("Expected a workspace src/*.test.ts or .tsx file");
  const source = readFileSync(path, "utf8");
  const cwd = join(ROOT, match[1]);
  const vitest = join(cwd, "node_modules/vitest/vitest.mjs");
  const child = spawnSync(
    process.execPath,
    [vitest, "run", match[2], "--reporter=json"],
    {
      cwd,
      encoding: "utf8",
      windowsHide: true,
      timeout: 120_000,
    },
  );
  if (child.error) throw child.error;
  if (child.stderr) process.stderr.write(child.stderr);
  let report;
  try {
    report = JSON.parse(child.stdout);
  } catch {
    throw Error("No readable Vitest report. Run the file directly.");
  }
  if (source !== readFileSync(path, "utf8")) {
    throw Error("Test file changed during the run");
  }
  return evaluate(report, child.status, file, source, bug, guard, baseline);
}

if (isMain(import.meta.url)) {
  try {
    console.log(run(process.argv.slice(2)));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
