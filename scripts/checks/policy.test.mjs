import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { compareReferences, audit, reviewSource } from "./changes.mjs";
import { forbidden, imports } from "./lint-architecture.mjs";
import { platformIssues, processIssues, scanPlatform } from "./platform.mjs";
import { affected } from "../verify.mjs";

test("current packages, storage, runtime and native configuration", () => {
  assert.deepEqual(scanPlatform(), []);
});

test("reject platform, packaging and storage drift", () => {
  const read = (p) =>
    readFileSync(new URL("../../" + p, import.meta.url), "utf8")
      .replace(
        /name = "tauri"\s+version = "\d+\.\d+/,
        'name = "tauri"\nversion = "1.99',
      )
      .replace('resolver = "2"', 'resolver = "1"')
      .replace("dev.leoncao.savi", "dev.leoncao.changed")
      .replaceAll("savi.token", "another.token")
      .replace('"tray-icon"', '"changed"');
  const files = new Set(["apps/web/postcss.config.js"]);
  const errors = platformIssues(read, files).join("\n");
  for (const key of [
    "minor",
    "resolver",
    "Desktop ID",
    "tray-icon",
    "Storage",
    "tray icons",
    "PostCSS".toLowerCase(),
  ])
    assert.ok(errors.includes(key), key + " missing in " + errors);
});

test("runtime tools share the no-console constructor", () => {
  const check = (s) => processIssues("crates/savi-daemon/src/a.rs", s);
  assert.deepEqual(check('crate::proc::tool("ffmpeg");'), []);
  assert.equal(check('Command::new("ffmpeg")').length, 1);
  assert.equal(check('proc::tool("pkill")').length, 1);
});

test("limit analytics imports and direct dependencies", () => {
  const file = "apps/web/src/feature.ts";
  for (const name of [
    "posthog-js",
    "electron",
    "yjs",
    "@powersync/web",
    "@electric-sql/client",
    "@automerge/automerge",
  ])
    assert.ok(forbidden(file, name));
  assert.ok(!forbidden("apps/web/src/posthog.ts", "posthog-js"));
  assert.ok(imports(file, 'posthog.capture("event")').length);
  assert.ok(!forbidden(file, "react"));
});

test("track HTTP methods, handlers and tables", () => {
  const file = "crates/savi-cloud/src/lib.rs";
  const route = '.route("/v2/reading/{id}",get(fetch).put(save))';
  const alter = "ALTER TABLE events ADD COLUMN note TEXT;";
  const changed = new Map();
  const check = (old, now) => compareReferences(file, old, now, changed);
  assert.equal(check("", route).length, 2);
  assert.equal(check(route, "").length, 2);
  assert.equal(check(route, route.replace("fetch", "latest")).length, 1);
  assert.equal(check("", alter).length, 1);
  const explanation = "// ALTER TABLE ADD COLUMN fails on a duplicate.\n";
  assert.deepEqual(check("", explanation + alter), check("", alter));
  assert.deepEqual(check(explanation + alter, ""), check(alter, ""));
  assert.equal(check("", 'ALTER TABLE "add" ADD COLUMN v TEXT;').length, 1);
  assert.deepEqual(check(route, route.replace(",get", ",\nget")), []);
  changed.set("docs/cloud-api/get-reading-id.md", "M");
  changed.set("docs/cloud-api/put-reading-id.md", "M");
  changed.set("docs/database/events.md", "M");
  assert.deepEqual(check("", route + "\n" + alter), []);
});

test("an undocumented migration and an overlong staged line fail", () => {
  const sql = "crates/savi-cloud/migrations/003.sql";
  const changed = new Map([
    [sql, "A"],
    ["src/a.ts", "A"],
  ]);
  const read = (path, old) =>
    old
      ? ""
      : path === sql
        ? "CREATE TABLE new_table (id INT);"
        : "a".repeat(81);
  assert.equal(audit({ changed, read }, true).errors.length, 2);
});

test("block silent failures and flag product copy", () => {
  const p = "packages/ui/src/Home.tsx";
  assert.equal(reviewSource(p, "try { act() } catch {}").errors.length, 1);
  assert.equal(reviewSource(p, "<b>Savi</b>").notices.length, 1);
  assert.deepEqual(reviewSource(p, 'const key="savi.id"').notices, []);
});

test("verification follows dependencies and includes changes to itself", () => {
  assert.ok(affected(["crates/savi-core/src/lib.rs"]).privacy);
  assert.ok(affected(["packages/shared/src/index.ts"]).ui);
  assert.ok(affected(["scripts/verify.mjs"]).rust);
  assert.ok(!affected(["docs/README.md"]).privacy);
});

test("ambient capture cannot write raw files or send requests", () => {
  const file = "crates/savi-daemon/src/ambient.rs";
  for (const code of ["reqwest::Client::new()", "fs::write(p, buf)"])
    assert.equal(processIssues(file, code).length, 1);
  assert.deepEqual(processIssues(file, "transcribe(samples)"), []);
});
