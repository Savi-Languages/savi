import assert from "node:assert/strict";
import test from "node:test";
import { iosMismatches, iosVersions } from "./ios-versions.mjs";

const version = "0.76.2-rc.1";
const settings = {
  MARKETING_VERSION: "0.76.2",
  CURRENT_PROJECT_VERSION: "76002",
};

function config(name, values) {
  const lines = Object.entries(values)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => "  " + key + " = " + value + ";");
  return [
    "buildSettings = {",
    "  INFOPLIST_FILE = App/Info.plist;",
    ...lines,
    "};",
    "name = " + name + ";",
  ].join("\r\n");
}

test("iOS uses numeric versions in both configurations", () => {
  assert.deepEqual(iosVersions(version), settings);
  const project = config("Debug", settings) + config("Release", settings);
  assert.deepEqual(iosMismatches(project, version), []);
});

for (const name of ["Debug", "Release"]) {
  const other = name === "Release" ? "Debug" : "Release";
  for (const key of Object.keys(settings)) {
    test(name + " rejects stale and missing " + key, () => {
      for (const value of ["1", undefined]) {
        const project = config(other, settings)
          + config(name, { ...settings, [key]: value });
        const errors = iosMismatches(project, version);
        assert.equal(errors.length, 1);
        assert.ok(errors[0].startsWith(name + " " + key));
      }
    });
  }
}
