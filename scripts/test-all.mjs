#!/usr/bin/env node
//   pnpm test               everything
//   pnpm test --quick       skip the cargo suites
//   pnpm test --no-mobile   skip the Playwright run
//   pnpm test --list        print the steps and exit

import { spawn } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isMain } from "./is-main.mjs";
import { needsShell, quoteForCmd, resolveTool } from "./spawn-tool.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

// Windows starts pnpm.cmd through a shell. Keep arguments safe to quote.
export const SHELL_METACHARACTERS = /[&|<>^]/;

// Widespread formatting failures can indicate a CRLF checkout.
export const CRLF_SUSPECT_FILES = 20;

/**
 * How to read a pass/fail count out of a step's output.
 *
 * Each returns `{ passed, failed }`, or null when the step has no countable
 * tests and should be reported as one check.
 */
export const COUNTERS = {
  // vitest, once per workspace package: "Tests  1226 passed (1226)" and
  // "Tests  1 failed | 1225 passed (1226)".
  vitest(out) {
    let passed = 0;
    let failed = 0;
    let seen = false;
    for (const m of out.matchAll(/Tests\s+(.+?)\(\d+\)/g)) {
      seen = true;
      const line = m[1];
      passed += Number(/(\d+) passed/.exec(line)?.[1] ?? 0);
      failed += Number(/(\d+) failed/.exec(line)?.[1] ?? 0);
    }
    // No summary can mean a startup crash. Avoid reporting zero tests.
    return seen ? { passed, failed } : null;
  },

  // node:test's TAP-ish summary: "# pass 243" / "# fail 0", or the
  // "ℹ pass 243" form depending on reporter.
  nodeTest(out) {
    const pass = /^[#ℹ]\s*pass\s+(\d+)/m.exec(out);
    const fail = /^[#ℹ]\s*fail\s+(\d+)/m.exec(out);
    if (!pass) return null;
    return { passed: Number(pass[1]), failed: Number(fail?.[1] ?? 0) };
  },

  // playwright's list reporter ends with "  48 passed (43.3s)" and, above
  // it, "  6 failed" followed by the failing test names.
  playwright(out) {
    const passed = /^\s*(\d+) passed/m.exec(out);
    const failed = /^\s*(\d+) failed/m.exec(out);
    if (!passed && !failed) return null;
    return {
      passed: Number(passed?.[1] ?? 0),
      failed: Number(failed?.[1] ?? 0),
    };
  },

  // cargo prints one "test result: ok. N passed; M failed; …" per target.
  cargo(out) {
    let passed = 0;
    let failed = 0;
    let seen = false;
    for (const m of out.matchAll(
      /test result: \w+\. (\d+) passed; (\d+) failed/g,
    )) {
      seen = true;
      passed += Number(m[1]);
      failed += Number(m[2]);
    }
    return seen ? { passed, failed } : null;
  },
};

/** `count: null` means "report as one check", not "has no tests". */
const STEPS = [
  { name: "version:check", cmd: ["pnpm", "version:check"] },
  { name: "architecture", cmd: ["pnpm", "lint:architecture"] },
  { name: "lint:width", cmd: ["pnpm", "lint:width"] },
  { name: "lint:eol", cmd: ["pnpm", "lint:eol"] },
  {
    name: "prettier --check",
    cmd: [
      "pnpm",
      "exec",
      "prettier",
      "--check",
      "**/*.{ts,tsx,mjs,js,css,yml,yaml}",
    ],
    hintWhen: (out) => {
      const m = /Code style issues found in (\d+) files/.exec(out);
      return m !== null && Number(m[1]) >= CRLF_SUSPECT_FILES;
    },
    hint: [
      "that many files at once is usually line endings, not formatting.",
      "  run:  pnpm lint:eol",
      "        it names the files and the remedy, and if it passes then",
      "        this really is formatting — prettier --write one file and",
      "        `git diff` it to see what it objects to.",
    ].join("\n"),
  },
  { name: "cargo fmt --check", cmd: ["cargo", "fmt", "--all", "--check"] },
  { name: "typecheck", cmd: ["pnpm", "typecheck"] },
  { name: "scripts", cmd: ["pnpm", "test:scripts"], count: "nodeTest" },
  { name: "typescript", cmd: ["pnpm", "test:ts"], count: "vitest" },
  {
    name: "savi-core",
    cmd: ["cargo", "test", "-p", "savi-core"],
    count: "cargo",
    cargo: true,
  },
  {
    name: "savi-study",
    cmd: ["cargo", "test", "-p", "savi-study"],
    count: "cargo",
    cargo: true,
  },
  {
    name: "savi-cloud",
    cmd: ["cargo", "test", "-p", "savi-cloud", "--features", "postgres"],
    count: "cargo",
    cargo: true,
  },
  {
    name: "savi-daemon",
    cmd: ["cargo", "test", "-p", "savi-daemon"],
    count: "cargo",
    cargo: true,
  },
  {
    name: "mobile",
    cmd: ["pnpm", "test:mobile"],
    count: "playwright",
    hintWhen: (out) => /Executable doesn't exist|playwright install/.test(out),
    // Only apps/web declares Playwright, so the install needs its filter.
    hint: [
      "mobile could not start: Playwright's browsers are not installed.",
      "  install them:  pnpm --filter @savi/web exec playwright install \\",
      "                   chromium webkit",
      "  or skip them:  pnpm test --no-mobile",
    ].join("\n"),
  },
];

export function stepsFor({ quick = false, mobile = true } = {}) {
  return STEPS.filter((s) => {
    if (s.name === "mobile") return mobile;
    if (quick && s.cargo) return false;
    return true;
  });
}

/** Pad a name so the result column lines up. */
const pad = (s, n) => s + " ".repeat(Math.max(0, n - s.length));

/**
 * Run one step, streaming its output and keeping a copy to count from.
 *
 * `stdio: "inherit"` would stream without letting us count; capturing would
 * count without letting us stream. So: pipe, and tee each chunk to our own
 * stdout as it arrives.
 */
function run(step) {
  return new Promise((resolve) => {
    const started = Date.now();
    const [cmd, ...args] = step.cmd;
    // Resolve the real program (`pnpm` -> `pnpm.cmd` on Windows), and when
    // that turns out to need a shell, quote the arguments ourselves rather
    // than letting cmd.exe re-split a concatenated line.
    const program = resolveTool(cmd);
    const useShell = needsShell(program);
    const child = spawn(program, useShell ? args.map(quoteForCmd) : args, {
      cwd: ROOT,
      shell: useShell,
      // We did the quoting; stop the shell layer from doing it again.
      windowsVerbatimArguments: useShell,
    });
    let out = "";
    const tee = (chunk) => {
      const text = chunk.toString();
      out += text;
      process.stdout.write(text);
    };
    child.stdout.on("data", tee);
    child.stderr.on("data", tee);
    child.on("error", (e) => {
      out += `${e.message}\n`;
      process.stdout.write(`${e.message}\n`);
    });
    child.on("close", (code) => {
      const counter = step.count ? COUNTERS[step.count] : null;
      const ok = code === 0;
      resolve({
        ...step,
        ok,
        // Only shown on a failure this detector recognises, so a red run
        // for any other reason does not get told to install a browser.
        hint: !ok && step.hintWhen?.(out) ? step.hint : null,
        seconds: (Date.now() - started) / 1000,
        counts: counter ? counter(out) : null,
      });
    });
  });
}

const RULE = "─".repeat(72);

async function main(argv) {
  const quick = argv.includes("--quick");
  // `--mobile` is still accepted, and now redundant.
  const mobile = !argv.includes("--no-mobile");
  const steps = stepsFor({ quick, mobile });

  if (argv.includes("--list")) {
    for (const s of steps) console.log(`${s.name}  ${s.cmd.join(" ")}`);
    return 0;
  }

  const results = [];
  for (const step of steps) {
    console.log(`\n${RULE}\n▶ ${step.name}  (${step.cmd.join(" ")})\n`);
    results.push(await run(step));
  }

  // The table, after everything, so the verdict is the last thing on screen
  // even though each step's own output has already gone by.
  const width = Math.max(...steps.map((s) => s.name.length));
  console.log(`\n${RULE}`);
  for (const r of results) {
    const count = r.counts
      ? `${r.counts.passed} passed` +
        (r.counts.failed > 0 ? `, ${r.counts.failed} FAILED` : "")
      : r.ok
        ? "ok"
        : "FAILED";
    console.log(
      `${pad(r.name, width)}  ${r.ok ? "ok  " : "FAIL"}  ` +
        `${pad(count, 22)}(${r.seconds.toFixed(1)}s)`,
    );
  }

  const passed = results.reduce((n, r) => n + (r.counts?.passed ?? 0), 0);
  const failed = results.reduce((n, r) => n + (r.counts?.failed ?? 0), 0);
  const checks = results.filter((r) => !r.counts);
  const seconds = results.reduce((n, r) => n + r.seconds, 0);
  const broken = results.filter((r) => !r.ok);

  console.log(RULE);
  console.log(
    `${passed} tests passed` +
      (failed > 0 ? `, ${failed} FAILED` : "") +
      ` · ${checks.filter((c) => c.ok).length}/${checks.length} checks ok` +
      ` · ${seconds.toFixed(0)}s`,
  );
  if (quick) console.log("(--quick: the cargo suites were skipped)");
  if (!mobile) console.log("(--no-mobile: the Playwright run was skipped)");
  if (broken.length > 0) {
    console.log(`FAILED: ${broken.map((r) => r.name).join(", ")}`);
    // Last, under the verdict, where a failing run actually looks.
    for (const r of broken.filter((b) => b.hint)) console.log(r.hint);
    console.log("Scroll up to each ▶ heading for that step's own output.");
    return 1;
  }
  console.log("everything green");
  return 0;
}

if (isMain(import.meta.url)) {
  process.exit(await main(process.argv.slice(2)));
}
