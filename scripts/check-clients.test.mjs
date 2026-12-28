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
    Number(args.includes("compile")),
  );
  assert.equal(report.checks[0].build, "unrun");
  assert.equal(report.checks[0].tests, "failed");
  assert.match(report.checks[0].failedCommand, /compile/);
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

test("launches the unpacked extension after building it", async () => {
  const calls = [];
  const { checks } = await checkClients(["extension"], "win32", (args) => {
    calls.push(args);
    return Number(args.includes("qa/extension-shell.test.mjs"));
  });
  assert.ok(calls.some((args) => args.includes("build:extension")));
  assert.equal(checks[0].build, "passed");
  assert.ok(
    calls.some((args) => args.includes("qa/extension-reading.test.mjs")),
  );
  assert.equal(checks[0].smoke, "failed");
});
