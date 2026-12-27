import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { execFileSync, spawnSync } from "node:child_process";
import { resolve } from "node:path";
import test from "node:test";

const read = (path) =>
  readFileSync(new URL("../" + path, import.meta.url), "utf8");

test("web analytics uses the live channel condition for both variables", () => {
  const yaml = read(".github/workflows/deploy-web.yml");
  const live =
    "github.event_name != 'pull_request' && " +
    "github.ref == 'refs/heads/main'";
  for (const key of ["VITE_POSTHOG_HOST", "VITE_POSTHOG_KEY"]) {
    assert.ok(
      yaml
        .replace(/: >-/g, ":")
        .replace(/\s+/g, " ")
        .includes(key + ": ${{ " + live + " && vars." + key + " || '' }}"),
    );
  }
  assert.match(read("apps/web/src/posthog.ts"), /capture_exceptions: false/);
  assert.match(read("apps/web/qa/analytics.tsx"), /startWebAnalytics\(/);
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

test("required installers gate publication, Arm remains optional", () => {
  const yaml = read(".github/workflows/release-desktop.yml");
  const gate = yaml
    .slice(yaml.indexOf('prefix="Savi_'), yaml.indexOf("# No checkout:"))
    .replaceAll("\r", "");
  assert.match(gate, /^prefix=/);
  assert.doesNotMatch(gate, /\bgh\b/);
  const bash =
    process.platform === "win32"
      ? resolve(
          execFileSync("git", ["--exec-path"], { encoding: "utf8" }).trim(),
          "../../../bin/bash.exe",
        )
      : "bash";
  const required = ["aarch64.dmg", "x64-setup.exe", "x64_en-US.msi"];
  function check(files, arm = "true") {
    const assets = files.map((f) => "Savi_1.2.3_" + f).join("\n");
    const result = spawnSync(bash, ["-ec", gate], {
      encoding: "utf8",
      env: { ...process.env, assets, TAG: "v1.2.3", ARM: arm },
    });
    assert.ifError(result.error);
    return result;
  }
  assert.equal(check(required, "false").status, 0);
  const optional = check(required);
  assert.equal(optional.status, 0);
  assert.match(optional.stdout, /::warning/);
  const full = check([...required, "arm64-setup.exe"]);
  assert.equal(full.status, 0);
  assert.doesNotMatch(full.stdout, /::warning/);
  for (const missing of required) {
    const files = required.filter((f) => f !== missing);
    assert.equal(check([...files, missing + ".sig"]).status, 1);
  }
});
