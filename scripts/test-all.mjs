#!/usr/bin/env node
// `pnpm test` — everything at once, with one summary at the end.
//
// Before this, verifying a change meant remembering six commands
// (`test:ts`, `test:scripts`, three `cargo test`s, `typecheck`) plus the two
// checks nobody ran by hand (`version:check`, `lint:width`) and the two that
// only became meaningful once the repo was formatted (`cargo fmt --check`,
// `prettier --check`). Missing one is how a broken `.mjs` reached a commit
// during the 80-column sweep: the script suite was the one I had not run.
//
// ## What it runs, and what it deliberately does not
//
// Everything, including `test:mobile` — the Playwright run over real
// Chromium and WebKit. It was opt-in at first, on the theory that a real
// browser is too heavy for the default; it is 45 seconds, and while it sat
// behind a flag it went red unnoticed on a stale assertion (SV-10 added a
// fourth review-menu card and nothing told the spec). A check nobody runs
// is not a check. `--no-mobile` opts out — explicitly, which is the point:
// a missing browser install FAILS the run and names both ways out, rather
// than skipping itself quietly.
//
// `cargo test -p savi-daemon` is included even though it is the slowest
// thing here, because it is the crate with the most surface. `--quick` skips
// the three cargo suites for a fast loop on a TypeScript-only change.
//
// ## How it reports
//
// Each step's output is streamed through LIVE, under a header naming it, and
// the summary comes after. It used to capture everything and print only what
// failed, which was wrong twice over: a `savi-cloud` run is three minutes of
// apparent silence, and when the TypeScript step failed the vitest output
// that said WHY had been swallowed — the summary could only report "1
// FAILED".
//
// The pass/fail counts are parsed from that same output as it goes by —
// vitest's "Tests  N passed", node:test's "# pass N", cargo's "test result:"
// lines — and totalled at the end. A step with no countable tests (a
// typecheck, a format check) reports as a single check. Every step runs even
// when an earlier one fails, because "what else is broken?" is the question
// you actually have after the first red line; the exit code is non-zero if
// any step failed.
//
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

/**
 * Windows needs a shell to start `pnpm`, because what is on PATH there is
 * `pnpm.cmd` and `spawn` refuses a batch file without one — without this
 * every step failed ENOENT.
 *
 * The first version passed `shell: true` and relied on a test that no
 * argument contained `& | < > ^`. Node disagrees with that bargain and says
 * so on every step: "[DEP0190] Passing args to a child process with shell
 * option true can lead to security vulnerabilities, as the arguments are
 * not escaped, only concatenated." It is right — the quoting has to happen
 * on the way in. `spawn-tool.mjs` already does exactly that (it exists
 * because Node 24 turned the same mistake into `spawn EINVAL` out of
 * `dev:remote:*`), so this borrows its three pieces rather than keeping a
 * second, worse answer to the same question.
 */
export const SHELL_METACHARACTERS = /[&|<>^]/;

/**
 * How many prettier complaints mean "line endings" rather than "formatting".
 *
 * A real formatting lapse is one file, or a handful from one commit. The
 * repo-wide number only happens when every file is wrong in the same way,
 * and there is one way for that to be true.
 */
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
    // No summary line at all means vitest never got to run — a missing
    // native module, a config error. `{passed: 0}` renders as "0 passed",
    // which reads like an empty suite rather than a crash; null makes the
    // step report as one failed check instead. Seen for real on Windows,
    // where a missing @rollup/rollup-win32-arm64-msvc printed
    // "typescript  FAIL  0 passed".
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
  { name: "lint:width", cmd: ["pnpm", "lint:width"] },
  {
    name: "prettier --check",
    cmd: [
      "pnpm",
      "exec",
      "prettier",
      "--check",
      "**/*.{ts,tsx,mjs,js,css,yml,yaml}",
    ],
    // Dozens of files flagged at once is not dozens of misformatted files.
    // Prettier's `endOfLine` default is "lf", so a CRLF working tree fails
    // every text file in the repo and says nothing about why — reported
    // from Windows as 335 files when not one was actually misformatted.
    // `.gitattributes` prevents it; this is for a checkout that predates
    // the attributes, where the files on disk are still CRLF.
    hintWhen: (out) => {
      const m = /Code style issues found in (\d+) files/.exec(out);
      return m !== null && Number(m[1]) >= CRLF_SUSPECT_FILES;
    },
    hint: [
      "that many files at once is usually line endings, not formatting.",
      "  check one:   git ls-files --eol packages/ui/src/lib/format.ts",
      "    w/crlf     the working tree is CRLF. Commit or stash first,",
      "               then:  git checkout-index -a -f",
      "               (it overwrites every file from the index)",
      "    attr/      empty means .gitattributes is not in effect yet;",
      "               pull first, then run the above",
      "    w/lf       line endings are fine and this is real formatting:",
      "               prettier --write one file and `git diff` it to see",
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
    // Playwright needs its browser binaries, a separate ~400MB download
    // that `pnpm install` does not fetch. Missing them FAILS the run: the
    // alternative was a quiet "skip", and a check that excuses itself is
    // the thing this script exists to stop. The detector is only here to
    // say what to do about it, since playwright's own advice covers
    // installing and not the other way out.
    hintWhen: (out) => /Executable doesn't exist|playwright install/.test(out),
    // `pnpm exec playwright` does NOT resolve from the repo root —
    // `@playwright/test` is a devDependency of apps/web alone, so a bare
    // exec fails with ERR_PNPM_RECURSIVE_EXEC_FIRST_FAIL and reads as
    // "Playwright isn't installed", which sent one person to
    // `pnpm create playwright` and a second, competing config. The filter
    // is what CI uses; the two browser names are all this suite drives,
    // and naming them skips the Firefox download.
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
