import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const ios = "apps/mobile/ios/App/App.xcodeproj/project.pbxproj";
const android = "apps/mobile/android/app/build.gradle";

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "savi-version-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = (file) => join(dir, file);
  const read = (file) => readFileSync(path(file), "utf8");
  const write = (file, data) => writeFileSync(path(file), data);
  const copy = (file) => {
    mkdirSync(dirname(path(file)), { recursive: true });
    copyFileSync(join(root, file), path(file));
  };
  for (const file of [
    "scripts/set-version.mjs",
    "scripts/native-versions.mjs",
    "package.json",
    "apps/desktop/package.json",
    "apps/desktop/src-tauri/tauri.conf.json",
    "apps/mobile/package.json",
    "apps/web/package.json",
    "apps/extension/package.json",
    "packages/ui/package.json",
    "packages/shared/package.json",
    "Cargo.toml",
    "Cargo.lock",
    ios,
    android,
  ])
    copy(file);
  const members = read("Cargo.toml").match(/members = \[([^\]]*)\]/s)[1];
  for (const [, member] of members.matchAll(/"([^"]+)"/g)) {
    copy(join(member, "Cargo.toml"));
  }

  function run(arg = "--check") {
    const result = spawnSync(
      process.execPath,
      ["scripts/set-version.mjs", arg],
      {
        cwd: dir,
        encoding: "utf8",
      },
    );
    if (result.error) throw result.error;
    return result;
  }
  function ok(arg) {
    const result = run(arg);
    assert.equal(result.status, 0, result.stderr);
  }
  function reject(file, broken, field) {
    const original = read(file);
    assert.notEqual(broken, original);
    write(file, broken);
    const result = run();
    write(file, original);
    assert.equal(result.status, 1, field);
    assert.ok(result.stderr.includes(field), result.stderr);
  }
  return { ok, read, reject, write, run };
}

test("version check includes the App and both extensions", (t) => {
  const { ok, read, reject } = fixture(t);
  ok();
  const text = read(ios);
  for (const key of ["CURRENT_PROJECT_VERSION", "MARKETING_VERSION"]) {
    const fields = [...text.matchAll(new RegExp(key + " = [^;]+;", "g"))];
    assert.equal(fields.length, 6);
    const labels = [
      "App Debug",
      "App Release",
      "Broadcast Debug",
      "Broadcast Release",
      "Share Debug",
      "Share Release",
    ];
    for (const [index, match] of fields.entries()) {
      const before = text.slice(0, match.index);
      const after = text.slice(match.index + match[0].length);
      reject(
        ios,
        before + key + " = 999999999;" + after,
        labels[index] + " " + key,
      );
    }
    reject(ios, text.replace(fields[0][0], ""), key);
    reject(ios, text.replace(fields[0][0], "$& $&"), key);
  }
});

test("version check requires one complete Android name and code", (t) => {
  const { read, reject } = fixture(t);
  const gradle = read(android);
  for (const key of ["versionCode", "versionName"]) {
    const field = new RegExp(key + " [^\\s]+");
    const wrong = key === "versionName" ? '"9.42.1"' : "942001";
    reject(android, gradle.replace(field, key + " " + wrong), key);
    reject(android, gradle.replace(field, ""), key);
    reject(android, gradle.replace(field, "$&\n        $&"), key);
  }
  const badCode = gradle.replace(/versionCode \d+/, "$& + 1");
  reject(android, badCode, "versionCode");
});

test("prereleases retain their name and share the numeric build", (t) => {
  const { ok, read } = fixture(t);
  ok("1.2.3-rc.1");
  ok();
  const project = read(ios);
  assert.equal(project.split("CURRENT_PROJECT_VERSION = 1002003;").length, 7);
  assert.equal(project.split("MARKETING_VERSION = 1.2.3-rc.1;").length, 7);
  assert.match(read(android), /versionCode 1002003\b/);
  assert.match(read(android), /versionName "1\.2\.3-rc\.1"/);
});

test("requires live Gradle settings in defaultConfig", (t) => {
  const { read, reject } = fixture(t);
  const gradle = read(android);
  const key = "versionCode";
  const line = gradle.match(/versionCode \d+/)[0];
  const absent = gradle.replace(line, "");
  reject(android, absent + "\n/*\n" + line + "\n*/\n", key);
  reject(android, absent + "\nother {\n  " + line + "\n}\n", key);
  const ndk = absent.replace("ndk {", "ndk {\n            " + line + "\n");
  reject(android, ndk, key);
});

test("updates only live declarations and accepts quoted plist paths", (t) => {
  const { read, write, ok } = fixture(t);
  const example = '// versionCode 1234\n// versionName "0.1.0"\n';
  write(
    android,
    example + read(android).replace(/versionCode \d+/, "$&; // live"),
  );
  write(ios, read(ios).replace("= App/Info.plist;", '= "App/Info.plist";'));
  ok();
  ok("1.2.3");
  ok();
  assert.ok(read(android).startsWith(example));
  assert.ok(read(android).includes("versionCode 1002003; // live"));
});

test("does not count a detached Broadcast release configuration", (t) => {
  const { read, reject } = fixture(t);
  const project = read(ios);
  const field = /buildConfigurations = \(\w+,(\w+),\);/;
  const [, id] = project.match(field);
  const detached = project.replace(field, (text) => text.replace(id, "BAD"));
  reject(ios, detached, "Broadcast Release");
});

test("an unsupported build expression cannot trigger a partial bump", (t) => {
  const { read, write, run } = fixture(t);
  const before = read("package.json");
  const project = read(ios);
  const custom = read(android).replace(/versionCode \d+/, "$& + 1");
  write(android, custom);
  const result = run("1.2.3");
  assert.equal(result.status, 1);
  assert.match(result.stderr, /versionCode/);
  assert.equal(read("package.json"), before);
  assert.equal(read(android), custom);
  assert.equal(read(ios), project);
});

test("rejects Android output and flavor version overrides", (t) => {
  const { read, reject } = fixture(t);
  const gradle = read(android);
  for (const [key, block] of [
    [
      "versionCode",
      `androidComponents.onVariants { variant ->
      variant.outputs.each { output -> output.versionCode.set(42) }
    }`,
    ],
    [
      "versionNameOverride",
      `android.applicationVariants.all { variant ->
      variant.outputs.each { output -> output.versionNameOverride = '9.0.0' }
    }`,
    ],
    [
      "versionNameSuffix",
      `android.buildTypes.debug {
      versionNameSuffix '.debug'
    }`,
    ],
    [
      "versionCode",
      `android.productFlavors {
      demo { versionCode 42 }
    }`,
    ],
  ]) {
    reject(android, `${gradle}\n${block}\n`, key);
  }
});

test("rejects mutations through quoted Android version properties", (t) => {
  const { read, reject } = fixture(t);
  const gradle = read(android);
  reject(
    android,
    `${gradle}\nandroidComponents.onVariants { variant ->
      variant.outputs.each { output -> output.'versionCode'.set(42) }
    }\n`,
    "versionCode",
  );
});

test("accepts ordinary Android variants that read version values", (t) => {
  const { read, write, ok } = fixture(t);
  write(
    android,
    `${read(android)}\nandroidComponents.onVariants { variant ->
      variant.outputs.each { output ->
        logger.info(output.versionCode.get().toString())
        logger.info(output.'versionName'.get())
      }
    }\n`,
  );
  ok();
});

test("rejects iOS device SDK overrides of either version field", (t) => {
  const { read, reject } = fixture(t);
  const text = read(ios);
  for (const key of ["MARKETING_VERSION", "CURRENT_PROJECT_VERSION"]) {
    const field = new RegExp(key + " = [^;]+;");
    const setting = `"${key}[sdk=iphoneos*]" = 42;`;
    reject(ios, text.replace(field, `$& ${setting}`), key);
  }
});

test("extension manifest follows the global version", (t) => {
  const { ok, read, reject } = fixture(t);
  const path = "apps/extension/package.json";
  const version = () => JSON.parse(read(path)).version;
  ok("1.2.3-rc.1");
  assert.equal(version(), "1.2.3-rc.1");
  ok();
  ok("2.4.6");
  assert.equal(version(), "2.4.6");
  ok();
  reject(path, read(path).replace("2.4.6", "2.4.5"), path);
});
