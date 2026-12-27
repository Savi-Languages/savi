import assert from "node:assert/strict";
import test from "node:test";
import { captureHost } from "./capture-host.mjs";

const resume = Date.parse("2027-01-02T04:32:00Z");

test("queued PRs run on Windows up to the Mac restart time", () => {
  for (const pr of ["59", "74", "77", "80", "92", "94"]) {
    assert.equal(captureHost(pr, resume - 1), "windows-latest");
    assert.equal(captureHost(pr, resume), "macos-latest");
    assert.equal(captureHost(pr, resume + 1), "macos-latest");
  }
});

test("manual runs and unrelated PRs keep the Mac host", () => {
  for (const pr of [undefined, "", "092", "93", "104", "192"]) {
    assert.equal(captureHost(pr, resume - 1), "macos-latest");
  }
  assert.equal(captureHost("92", Number.NaN), "macos-latest");
});
