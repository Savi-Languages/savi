import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (path) => readFileSync(new URL("../" + path, import.meta.url),
  "utf8");

test("web analytics uses the live channel condition for both variables", () => {
  const yaml = read(".github/workflows/deploy-web.yml");
  const live = "github.event_name != 'pull_request' && " +
    "github.ref == 'refs/heads/main'";
  for (const key of ["VITE_POSTHOG_HOST", "VITE_POSTHOG_KEY"]) {
    assert.ok(yaml.includes(key + ": ${{ " + live + " && vars." +
      key + " || '' }}"));
  }
  const entries = ["apps/web/src/posthog.ts", "apps/web/qa/analytics.tsx"];
  for (const path of entries) {
    assert.match(read(path), /capture_exceptions: false/);
  }
});

test("release notes preserve OS checks and qualify optional assets", () => {
  const yaml = read(".github/workflows/release-desktop.yml");
  const body = yaml.split("releaseBody: |")[1];
  assert.doesNotMatch(body, /xattr|open anyway|run anyway/i);
  assert.match(body, /Windows on Arm is optional/);
  assert.match(body, /stop and report/i);
  const path = "apps/desktop/src-tauri/tauri.macos.conf.json";
  const { bundle } = JSON.parse(read(path));
  assert.equal(bundle.macOS.signingIdentity, "-");
  assert.equal(bundle.macOS.hardenedRuntime, false);
  assert.deepEqual(bundle.externalBin, ["binaries/ffmpeg", "binaries/ffprobe"]);
});
