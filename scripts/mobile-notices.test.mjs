import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { checkNotices } from "./mobile-notices.mjs";

const directory = new URL("../docs/mobile/licenses/", import.meta.url);
const files = ["whisper.cpp", "whisper-model", "fzstd", "fflate", "sql.js"];
const notices = files.map((name) => {
  const file = name + "-LICENSE.txt";
  return file + "\n\n" + readFileSync(new URL(file, directory), "utf8");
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
