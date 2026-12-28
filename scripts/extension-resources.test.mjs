import assert from "node:assert/strict";
import test from "node:test";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { checkResources } from "../apps/extension/scripts/check-resources.mjs";

test("browser checks work from a path with spaces", (t) => {
  const root = mkdtempSync(join(tmpdir(), "browser workspace "));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const dir of ["common/locales", "extension/src/entrypoints"]) {
    mkdirSync(join(root, dir), { recursive: true });
  }
  function set(path, value) {
    writeFileSync(join(root, path), JSON.stringify(value));
  }
  const config = "common/supported-languages.json";
  const pages = "extension/src/pages.json";
  const ja = "common/locales/ja.json";
  set("common/locales/en.json", { title: { play: "Play" } });
  set(ja, { title: { play: "再生" } });
  set(pages, { pages: [{ pageScript: "show.js" }, {}] });
  set(config, ["en", "ja", "fr"]);
  assert.throws(() => checkResources(root), /Missing bundled locale: fr/);
  set(config, ["en", "en"]);
  assert.throws(() => checkResources(root), /Duplicate language/);
  set(config, ["en", "ja"]);
  assert.throws(() => checkResources(root), /Missing page script/);
  set("extension/src/entrypoints/show.ts", "");
  assert.deepEqual(checkResources(root), {
    locales: 2,
    keys: 1,
    scripts: ["show.js"],
  });
  set(pages, { pages: [{ script: "show.js" }] });
  assert.throws(() => checkResources(root), /No pageScript/);
  set(pages, { pages: [{ pageScript: "show.js" }] });
  set(ja, { "title.play": "再生" });
  assert.throws(() => checkResources(root), /translation keys/);
  set(config, ["en"]);
  assert.throws(() => checkResources(root), /ja missing/);
});
