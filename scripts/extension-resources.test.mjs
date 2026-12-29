import assert from "node:assert/strict";
import test from "node:test";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { verifyPublicFiles } from "./extension-manifest.mjs";
import { checkResources } from "../apps/extension/scripts/check-resources.mjs";

const extension = new URL("../apps/extension/", import.meta.url);
const read = (path) => readFileSync(new URL(path, extension), "utf8");

test("every page key has an exact-case favicon on all hosts", () => {
  const dir = new URL("public/page-favicons/", extension);
  const names = new Set(readdirSync(dir));
  const { pages } = JSON.parse(read("src/pages.json"));
  const missing = pages
    .map(({ key }) => key + ".ico")
    .filter((file) => !names.has(file));
  assert.deepEqual(missing, []);
});

test("bundled translations keep compatible keys and use Savi copy", () => {
  const codes = JSON.parse(read("src/supported-languages.json"));
  const stale = [];
  function visit(value, path) {
    if (typeof value === "string") {
      if (/asbplayer/i.test(value)) stale.push(path);
      return;
    }
    for (const [key, child] of Object.entries(value)) {
      visit(child, path + "." + key);
    }
  }
  for (const code of codes) {
    const data = JSON.parse(read(`public/asbplayer-locales/${code}.json`));
    assert.ok(data.binds.toggleAsbplayerSubtitleTrack1);
    visit(data, code);
  }
  for (const code of readdirSync(new URL("public/_locales/", extension))) {
    visit(JSON.parse(read(`public/_locales/${code}/messages.json`)), code);
  }
  assert.deepEqual(stale, []);
});

test("the tutorial keeps three greetings without upstream branding", () => {
  const captions = read("public/assets/tutorial.srt");
  assert.doesNotMatch(captions, /asbplayer/i);
  assert.match(captions, /Hi guys/);
  assert.match(captions, /こんにちは/);
  assert.match(captions, /안녕하세요/);
});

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
    mkdirSync(join(base, "page-favicons"));
    writeFileSync(join(base, "asbplayer-locales/en.json"), "{}");
  }
  writeFileSync(join(root, "public/assets/test-card.mp3"), "original");
  const media = join(output, "assets/test-card.mp3");
  assert.throws(() => verifyPublicFiles(root, output), /test-card/);
  writeFileSync(media, "broken");
  assert.throws(() => verifyPublicFiles(root, output), /test-card/);
  writeFileSync(media, "original");
  writeFileSync(join(root, "public/page-favicons/osnPlus.ico"), "icon");
  writeFileSync(join(output, "page-favicons/osnplus.ico"), "icon");
  assert.throws(() => verifyPublicFiles(root, output), /osnPlus/);
  rmSync(join(output, "page-favicons/osnplus.ico"));
  writeFileSync(join(output, "page-favicons/osnPlus.ico"), "icon");
  verifyPublicFiles(root, output);
  writeFileSync(join(output, "asbplayer-locales/en.json"), "");
  assert.throws(() => verifyPublicFiles(root, output), /en.json/);
});
