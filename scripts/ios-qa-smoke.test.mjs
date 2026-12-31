import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { commandTimeout, runSmoke } from "./ios-qa-smoke.mjs";

test("allow for cold boot and first install without relaxing launch", () => {
  assert.equal(commandTimeout("xcrun", ["simctl", "bootstatus"]), 480_000);
  assert.equal(commandTimeout("xcrun", ["simctl", "install"]), 210_000);
  for (const step of ["launch", "io", "shutdown", "delete"])
    assert.equal(commandTimeout("xcrun", ["simctl", step]), 180_000);
  assert.equal(commandTimeout("xcrun", ["swiftc"]), 180_000);
  assert.equal(commandTimeout("xcrun", ["other", "install"]), 180_000);
  assert.equal(commandTimeout("other", ["simctl", "install"]), 180_000);
});

const original = "00000000-0000-4000-8000-000000000001";
const created = "00000000-0000-4000-8000-000000000002";
const runtime = "com.apple.CoreSimulator.SimRuntime.iOS-18-4";
const type = "com.apple.CoreSimulator.SimDeviceType.iPhone-16";
const catalog = {
  devices: {
    [runtime]: [
      { name: "iPad", isAvailable: true, deviceTypeIdentifier: "tablet" },
      {
        udid: original,
        name: "iPhone 16",
        isAvailable: true,
        deviceTypeIdentifier: type,
      },
    ],
  },
};

function harness(options = {}) {
  const calls = [];
  const execute = (command, ...args) => {
    calls.push([command, ...args]);
    if (command === "plutil") {
      if (args[1] === "SaviInboxGroup")
        return options.group ?? "group.com.savilanguages.mobile.qa.inbox";
      if (args.at(-1).includes("SaviShare.appex")) {
        if (args[1] === "CFBundleIdentifier")
          return options.share ?? "com.savilanguages.mobile.qa.share";
        return "com.apple.share-services";
      }
      return options.bundle ?? "com.savilanguages.mobile.qa";
    }
    if (args[1] === "list") return JSON.stringify(options.list ?? catalog);
    if (args[1] === "create") return options.id ?? created;
    if (
      args[1] === "install" &&
      options.installMs > commandTimeout(command, args)
    )
      throw Object.assign(Error("Install timed out"), { code: "ETIMEDOUT" });
    if (args[1] === "launch" && options.fail) throw Error("Launch failed");
    if (args[1] === "io" && options.captureError)
      throw Error("Screenshot failed");
    if (command.endsWith("/recognize")) return options.text ?? "Savi QA stats";
    return "";
  };
  return {
    run: () => runSmoke(execute, "/tmp/synthetic", () => {}),
    calls,
    steps: () => calls.filter(([, cmd]) => cmd === "simctl"),
  };
}

test("rejects a mismatched Share target or app group before boot", async () => {
  for (const options of [
    { share: "com.savilanguages.mobile.share" },
    { group: "group.com.savilanguages.mobile.qa.capture" },
  ]) {
    const h = harness(options);
    await assert.rejects(h.run, /QA inbox/);
    assert.deepEqual(h.steps(), []);
  }
});

test("checks the visible QA shell on a disposable iPhone", async () => {
  const h = harness();
  await h.run();
  const steps = h.steps();
  assert.deepEqual(steps[1].slice(-2), [type, runtime]);
  assert.deepEqual(
    steps.map((a) => a[2]),
    [
      "list",
      "create",
      "bootstatus",
      "install",
      "launch",
      "io",
      "shutdown",
      "delete",
    ],
  );
  assert.ok(steps.slice(2).every((a) => a.includes(created)));
  assert.ok(steps.every((a) => !a.includes(original)));
  assert.equal(steps[4].at(-1), "com.savilanguages.mobile.qa");
});

test("a slow install still requires a visible QA screen", async () => {
  const h = harness({ installMs: 195_000 });
  await h.run();
  assert.ok(h.steps().some((a) => a[2] === "launch"));
  assert.ok(h.steps().some((a) => a[2] === "io"));
  const blank = harness({ installMs: 195_000, text: "" });
  await assert.rejects(blank.run, /QA screen/);
});

test("an install timeout cleans up without launching", async () => {
  const h = harness({ installMs: 210_001 });
  await assert.rejects(h.run, { code: "ETIMEDOUT" });
  assert.deepEqual(
    h
      .steps()
      .slice(3)
      .map((a) => a.slice(2, 4)),
    [
      ["install", created],
      ["shutdown", created],
      ["delete", created],
    ],
  );
});

test("selects the newest compatible runtime in any order", async () => {
  const ios = (version) => "com.apple.CoreSimulator.SimRuntime.iOS-" + version;
  const iphones = catalog.devices[runtime];
  const h = harness({
    list: {
      devices: {
        [ios("26-1")]: iphones,
        [ios("18-4")]: iphones,
        [ios("16-3")]: iphones,
      },
    },
  });
  await h.run();
  assert.equal(h.steps()[1].at(-1), ios("26-1"));
  const old = harness({ list: { devices: { [ios("16-3")]: iphones } } });
  await assert.rejects(old.run, /iPhone/);
  assert.equal(old.steps().length, 1);
});

test("rejects a normal app and a host with no iPhone", async () => {
  const normal = harness({ bundle: "com.savilanguages.mobile" });
  await assert.rejects(normal.run, /QA bundle/);
  assert.equal(normal.steps().length, 0);
  const empty = harness({ list: { devices: {} } });
  await assert.rejects(empty.run, /iPhone/);
  assert.equal(empty.steps().length, 1);
});

test("never modifies a pre-existing simulator or an invalid ID", async () => {
  for (const id of [original, "booted", "", "all"]) {
    const h = harness({ id });
    await assert.rejects(h.run, /simulator ID/);
    assert.equal(h.steps().length, 2);
  }
});

test("cleans up after launch or screen failures", async () => {
  for (const opts of [{ fail: true }, { captureError: true }, { text: "" }]) {
    const h = harness(opts);
    await assert.rejects(h.run, /failed|QA screen/);
    assert.deepEqual(h.steps().at(-1), ["xcrun", "simctl", "delete", created]);
  }
});

test("manual iOS QA runs exercise the simulator after building", () => {
  const workflow = readFileSync(
    new URL("../.github/workflows/native-mobile.yml", import.meta.url),
    "utf8",
  );
  const build = workflow.indexOf("build.mjs ios --qa");
  assert.ok(build > 0);
  const smoke = workflow.indexOf("node scripts/ios-qa-smoke.mjs");
  assert.ok(smoke > build);
  assert.match(workflow.slice(build, smoke), /if: .*workflow_dispatch/);
});
