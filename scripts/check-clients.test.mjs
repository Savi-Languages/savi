import assert from "node:assert/strict";
import test from "node:test";
import { checkClients, plan } from "./check-clients.mjs";

test("unsupported host or target fails before any client changes", async () => {
  const calls = [];
  for (const [platform, target] of [
    ["win32", "ios"],
    ["linux", "desktop"],
    ["darwin", "publish"],
  ]) {
    await assert.rejects(
      checkClients(["web", target], platform, (args) => calls.push(args)),
    );
  }
  assert.deepEqual(calls, []);
  assert.throws(() => plan([], "win32"));
});

test("builds the QA pair once, keeping device smoke open", async () => {
  const calls = [];
  const report = await checkClients(
    ["android", "desktop", "android"],
    "win32",
    (args) => {
      calls.push(args);
      return 0;
    },
  );
  assert.deepEqual(calls, [
    ["version:check"],
    ["build:android", "--qa"],
    ["test:desktop-shell"],
    ["build:desktop"],
  ]);
  assert.ok(
    report.checks.every((c) => c.build === "passed" && c.smoke === "unrun"),
  );
});

test("stops on version drift and records failures", async () => {
  const skipped = await checkClients(["web"], "linux", () => 1);
  assert.equal(skipped.checks[0].build, "unrun");
  const report = await checkClients(["extension", "web"], "linux", (args) =>
    Number(args.includes("check")),
  );
  assert.equal(report.checks[0].build, "unrun");
  assert.equal(report.checks[0].tests, "failed");
  assert.equal(report.checks[0].failedCommand, "pnpm extension check");
  assert.equal(report.checks[1].smoke, "offline shell passed");
});

test("reports test and build failures separately", async () => {
  const result = await checkClients(
    ["web", "desktop", "android"],
    "win32",
    (args) =>
      Number(
        args.includes("qa/offline-shell.test.mjs") ||
          args.includes("test:desktop-shell"),
      ),
  );
  const [web, desktop, android] = result.checks;
  assert.equal(web.build, "passed");
  assert.equal(web.smoke, "failed");
  assert.equal(desktop.tests, "failed");
  assert.equal(desktop.build, "unrun");
  assert.equal(android.build, "passed");
});

test("checks one WXT build before running browser tests", async () => {
  const calls = [];
  const { checks } = await checkClients(["extension"], "win32", (args) => {
    calls.push(args);
    return 0;
  });
  assert.deepEqual(calls, [
    ["version:check"],
    ["extension", "check"],
    ["extension", "build"],
    ["exec", "node", "scripts/extension-manifest.mjs"],
    ["extension", "qa:video-study"],
    ["exec", "node", "scripts/extension-browser.mjs"],
    [
      "--filter",
      "@savi/web",
      "exec",
      "node",
      "--test",
      "--test-concurrency=1",
      "qa/extension-shell.test.mjs",
      "qa/extension-reading.test.mjs",
    ],
  ]);
  assert.deepEqual(checks, [
    { client: "extension", tests: "passed", build: "passed", smoke: "passed" },
  ]);
});

test("a bad package stops the extension before launch", async () => {
  const calls = [];
  const { checks } = await checkClients(["extension"], "linux", (args) => {
    calls.push(args);
    return Number(args.includes("scripts/extension-manifest.mjs"));
  });
  assert.equal(checks[0].tests, "passed");
  assert.equal(checks[0].build, "failed");
  assert.equal(checks[0].smoke, "unrun");
  assert.ok(calls.at(-1).includes("scripts/extension-manifest.mjs"));
});

test("browser failures preserve the successful WXT build", async () => {
  for (const target of [
    "qa:video-study",
    "scripts/extension-browser.mjs",
    "qa/extension-shell.test.mjs",
    "qa/extension-reading.test.mjs",
  ]) {
    const { checks } = await checkClients(["extension"], "darwin", (args) =>
      Number(args.includes(target)),
    );
    assert.equal(checks[0].tests, "passed");
    assert.equal(checks[0].build, "passed");
    assert.equal(checks[0].smoke, "failed");
    assert.ok(checks[0].failedCommand.includes(target));
  }
});
