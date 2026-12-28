import assert from "node:assert/strict";
import test from "node:test";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { verifyPublicFiles } from "./extension-manifest.mjs";
import { checkResources } from "../apps/extension/scripts/check-resources.mjs";

test("browser checks work from a path with spaces", (t) => {
  const root = mkdtempSync(join(tmpdir(), "browser workspace "));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const dir of ["public/asbplayer-locales", "src/entrypoints"]) {
    mkdirSync(join(root, dir), { recursive: true });
  }
  function set(path, value) {
    writeFileSync(join(root, path), JSON.stringify(value));
  }
  const config = "src/supported-languages.json";
  const pages = "src/pages.json";
  const ja = "public/asbplayer-locales/ja.json";
  set("public/asbplayer-locales/en.json", { title: { play: "Play" } });
  set(ja, { title: { play: "再生" } });
  set(pages, { pages: [{ pageScript: "show.js" }, {}] });
  set(config, ["en", "ja", "fr"]);
  assert.throws(() => checkResources(root), /Missing bundled locale: fr/);
  set(config, ["en", "en"]);
  assert.throws(() => checkResources(root), /Duplicate language/);
  set(config, ["en", "ja"]);
  assert.throws(() => checkResources(root), /Missing page script/);
  set("src/entrypoints/show.ts", "");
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

test("Chrome includes the unchanged player resources", (t) => {
  const root = mkdtempSync(join(tmpdir(), "browser package "));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const output = join(root, "built");
  for (const dir of ["public", "built"]) {
    const base = join(root, dir);
    mkdirSync(join(base, "assets"), { recursive: true });
    mkdirSync(join(base, "asbplayer-locales"));
    writeFileSync(join(base, "asbplayer-locales/en.json"), "{}");
  }
  writeFileSync(join(root, "public/assets/test-card.mp3"), "original");
  const media = join(output, "assets/test-card.mp3");
  assert.throws(() => verifyPublicFiles(root, output), /test-card/);
  writeFileSync(media, "broken");
  assert.throws(() => verifyPublicFiles(root, output), /test-card/);
  writeFileSync(media, "original");
  verifyPublicFiles(root, output);
  writeFileSync(join(output, "asbplayer-locales/en.json"), "");
  assert.throws(() => verifyPublicFiles(root, output), /en.json/);
});
