import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { checkNotices } from "./mobile-notices.mjs";
import { checkSharedNotices, clientNotices } from "./client-notices.mjs";

const directory = new URL("../docs/mobile/licenses/", import.meta.url);
const files = ["whisper.cpp", "whisper-model", "fzstd", "fflate", "sql.js"];
const notices = files.map((name) => {
  const file = name + "-LICENSE.txt";
  return file + "\n\n" + readFileSync(new URL(file, directory), "utf8");
});

test("each client emits one notice file, including setup-only builds", () => {
  for (const native of [false, true]) {
    const assets = [];
    clientNotices({ native }).generateBundle.call({
      emitFile: (asset) => assets.push(asset),
    });
    assert.equal(assets.length, 1);
    const [asset] = assets;
    assert.equal(asset.fileName, "THIRD_PARTY_NOTICES.txt");
    checkSharedNotices(asset.source);
    for (const name of ["Lucide", "DM Sans", "Newsreader", "David Gouveia"]) {
      assert.ok(asset.source.includes(name));
      assert.throws(
        () => checkSharedNotices(asset.source.replace(name, "")),
        /Missing or modified/,
      );
    }
    if (native) assert.equal(checkNotices(asset.source), 5);
    else assert.doesNotMatch(asset.source, /whisper\.cpp-LICENSE/);
  }
});

test("checks full packaged notices across build hosts", () => {
  const text = notices.join("\n\n").replaceAll("\r\n", "\n");
  assert.equal(checkNotices(text), files.length);
  assert.equal(checkNotices(text.replaceAll("\n", "\r\n")), files.length);
});

test("rejects missing and truncated licenses", () => {
  for (const [index, entry] of notices.entries()) {
    const rest = notices.filter((_, i) => i !== index).join("\n\n");
    assert.throws(() => checkNotices(rest), /Missing or modified/);
    const truncated = rest + "\n\n" + entry.trim().slice(0, -24);
    assert.throws(() => checkNotices(truncated), /Missing or modified/);
  }
});
