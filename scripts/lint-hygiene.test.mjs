import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { gitFiles } from "./lint-files.mjs";
import { inspect, scanHygiene } from "./lint-hygiene.mjs";

const doc = (path, text = "# Guide") => ({ path, text });
const moduleFile = { path: "apps/web/src/index.ts" };
const guide = (name, purpose = "Browser QA") =>
  doc(
    "docs/README.md",
    "| [Web](../apps/web/) | " + purpose + " | [Page](" + name + ") |",
  );

test("maintained tree passes, including API indexes and data files", () => {
  const errors = scanHygiene();
  assert.deepEqual(errors, [], errors.join("\n"));
});

test("require a real owner, a purpose and an indexed page", () => {
  const page = doc("docs/review.md");
  const index = guide("review.md");
  assert.deepEqual(inspect([moduleFile, index, page]), []);
  for (const entries of [
    [index, page],
    [moduleFile, guide("review.md", "TBD"), page],
    [moduleFile, page],
    [moduleFile, guide("review.md", ""), page],
  ])
    assert.match(inspect(entries).join("\n"), /list owner/);
});

test("a guide entry cannot legitimize a temporary plan or PR log", () => {
  for (const path of [
    "feature-plans/watch-review.md",
    "superpowers/plans/2026-08-29-media-simulation.md",
    "watch-review-qa-2026-09-13.md",
    "reading-pr60-validation.md",
    "mobile/PLAN.md",
    "quick-fix.md",
  ]) {
    const page = doc("docs/" + path);
    const errors = inspect([moduleFile, guide(path), page]);
    assert.match(errors.join("\n"), /temporary plans/);
  }
});

test("API pages inherit ownership and must be reachable", () => {
  const base = [moduleFile, guide("cloud-api/README.md")];
  const page = doc("docs/cloud-api/term.md");
  const index = "docs/cloud-api/README.md";
  assert.deepEqual(
    inspect([...base, doc(index, "[term](./term.md)"), page]),
    [],
  );
  assert.match(inspect([...base, doc(index), page]).join("\n"), /entry/);
});

test("check paths from unchanged docs and ignore fenced examples", () => {
  const links = [
    "[code](apps/web/src/index.ts#start)",
    "[gone](docs/gone%20page.md?old=1)",
    "![image](docs/missing.png)",
    "[web](https://example.org) [section](#intro)",
    "~~~md",
    "[example](gone.md)",
    "~~~",
  ];
  const errors = inspect([moduleFile, doc("README.md", links.join("\n"))]);
  assert.equal(errors.length, 2);
  assert.match(errors[0], /README.md:2: missing path docs\/gone page.md/);
  assert.match(errors[1], /missing.png/);
});

test("reject build residue without banning fixtures or language data", () => {
  for (const path of [
    "apps/desktop/dist-probe/assets/index.js",
    "apps/web/dist/out.css",
    "apps/mobile/android/app/build/init.java",
    "apps/web/test-results/trace.zip",
    ".claude/integration-javascript_web/.posthog-wizard",
    "apps/desktop/public/vite.svg",
    "screen.webm",
  ])
    assert.match(inspect([{ path }]).join("\n"), /generated/);
  const size = 1024 ** 2 + 1;
  assert.deepEqual(
    inspect([
      { path: "crates/savi-core/data/lemmatization-es.txt", size },
      { path: "apps/web/qa/screenshots/coast.png", size: 15000 },
      { path: "apps/desktop/src-tauri/build.rs" },
      doc("crates/savi-core/data/WORDS-ATTRIBUTION.md"),
    ]),
    [],
  );
  assert.match(
    inspect([{ path: "crates/savi-core/data/copy.txt", size }])[0],
    /exceeds/,
  );
});

test("scan untracked files and catch force-added ignored files", (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "soak-hygiene-"));
  t.after(() => rmSync(cwd, { recursive: true }));
  const git = (...args) =>
    execFileSync("git", args, { cwd, windowsHide: true });
  git("init", "-q");
  writeFileSync(join(cwd, ".gitignore"), "cache.bin\n");
  writeFileSync(join(cwd, "cache.bin"), "output");
  assert.deepEqual(scanHygiene(cwd), []);
  writeFileSync(join(cwd, "notes.md"), "# Scratch");
  git("add", "-f", "cache.bin");
  const tracked = scanHygiene(cwd);
  assert.deepEqual(tracked, ["cache.bin: tracked despite .gitignore"]);
  const options = { includeUntracked: true };
  const errors = scanHygiene(cwd, options).join("\n");
  assert.match(errors, /notes.md: list owner/);
  assert.match(errors, /cache.bin: tracked despite/);
});

test("repository tests ignore scratch files but the CLI includes them", (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "soak-scratch-"));
  t.after(() => rmSync(cwd, { recursive: true }));
  const git = (...args) =>
    execFileSync("git", args, { cwd, windowsHide: true });
  git("init", "-q");
  writeFileSync(join(cwd, "video.bin"), Buffer.alloc(1024 * 1024 + 1));
  writeFileSync(join(cwd, "scratch.ts"), "// run();");
  writeFileSync(join(cwd, "tracked.ts"), "run();");
  git("add", "tracked.ts");
  const files = ["scratch.ts", "tracked.ts"];
  assert.deepEqual(gitFiles(cwd, {}, files), ["tracked.ts"]);
  const options = { includeUntracked: true };
  assert.deepEqual(gitFiles(cwd, options, files).sort(), files);
  assert.deepEqual(scanHygiene(cwd), []);
  assert.match(scanHygiene(cwd, options).join("\n"), /video.bin: exceeds/);
  git("add", "video.bin");
  assert.match(scanHygiene(cwd).join("\n"), /video.bin: exceeds/);
});

test("reject starter boilerplate while allowing a host README", () => {
  const path = "apps/desktop/README.md";
  const template = "This template should help get you started with Tauri.";
  assert.match(inspect([doc(path, template)])[0], /starter copy/);
  assert.deepEqual(inspect([doc(path, "# Desktop host")]), []);
});

test("a generic filename can still contain an implementation plan", () => {
  const page = doc("docs/capture.md", "# Native capture implementation plan");
  const errors = inspect([moduleFile, guide("capture.md"), page]);
  assert.match(errors.join("\n"), /temporary work/);
});

test("extension tutorials have individual paths and size limits", () => {
  const path = "apps/extension/extension/public/assets/tutorial.mp4";
  assert.deepEqual(inspect([{ path, size: 2 * 1024 ** 2 }]), []);
  assert.match(inspect([{ path, size: 3 * 1024 ** 2 }])[0], /exceeds/);
  const extra = { path: "apps/extension/docs/static/video/recording.mp4" };
  assert.match(inspect([extra])[0], /generated/);
});

test("Docusaurus routes resolve only to actual pages", () => {
  const root = "apps/extension/docs/";
  const index = doc(root + "blog/2025-05-31-news.mdx", "[A](../docs/a)");
  const page = doc(root + "docs/a.md", "# `[](/pattern)`");
  assert.deepEqual(inspect([index, page]), []);
  assert.match(inspect([index])[0], /missing path/);
  const sample = doc(root + "docs/b.md", "`[x](fake)` [y](real)");
  const errors = inspect([sample]);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /missing path .*real/);
  assert.match(inspect([doc("apps/extension/notes.md")])[0], /list owner/);
});
