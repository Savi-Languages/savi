#!/usr/bin/env node
// The GLOBAL semver, fanned out from the root package.json to every component
// (except the asbplayer fork, whose matching version is set in its own repo):
//
//   node scripts/set-version.mjs 0.2.0 # set everywhere node
//   scripts/set-version.mjs --check # verify everything matches (exit 1 if not)
//
// Touched files: root + workspace package.json "version", the Cargo workspace
// version ([workspace.package] — every crate inherits via version.workspace),
// tauri.conf.json (the desktop bundle version), and Cargo.lock's entries for
// our own crates. Rust code reads it as env!("CARGO_PKG_VERSION"); TS code can
// import its package.json. The cloud and daemon serve it at GET /v2/info.
//
// Cargo.lock is here because leaving it out does not merely skip a file — it
// leaves a COMMITTED file stale, so the next `cargo` invocation rewrites it and
// every worktree shows a spurious diff forever. Discarding that diff brings it
// straight back, and the drift compounds across bumps (the lock sat at 0.43.7
// while every manifest read 0.44.3). Nothing builds with `--locked` today, so
// this is noise rather than breakage; adding `--locked` to the Cargo.run
// image, which is ordinary build hardening, would turn it into breakage.

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

const PACKAGE_JSONS = [
  "package.json",
  "apps/desktop/package.json",
  "apps/web/package.json",
  "apps/mobile/package.json",
  "packages/ui/package.json",
  "packages/shared/package.json",
];
const TAURI_CONF = "apps/desktop/src-tauri/tauri.conf.json";
const CARGO_TOML = "Cargo.toml";
const CARGO_LOCK = "Cargo.lock";
const IOS_PROJECT = "apps/mobile/ios/App/App.xcodeproj/project.pbxproj";
const ANDROID_BUILD = "apps/mobile/android/app/build.gradle";

const arg = process.argv[2];
if (!arg) {
  console.error("usage: set-version.mjs <semver> | --check");
  process.exit(1);
}

const readJson = (p) => JSON.parse(readFileSync(join(root, p), "utf8"));
const cargoVersion = (s) => {
  // Only the [workspace.package] section's version line.
  const m = s.match(/\[workspace\.package\][^[]*?version = "([^"]+)"/s);
  if (!m) throw new Error("Cargo.toml: [workspace.package] version not found");
  return m[1];
};

/** Crate names of our own workspace members, read from each member's manifest
 *  rather than hardcoded — the directory and the crate name differ (
 *  apps/desktop/src-tauri is the crate `savi`), and a new member should not
 *  need this script edited. Only members that INHERIT the workspace version are
 *  returned; one pinning its own version is not ours to rewrite. */
const workspaceCrates = () => {
  const cargo = readFileSync(join(root, CARGO_TOML), "utf8");
  const membersLine = cargo.match(/members = \[([^\]]*)\]/s);
  if (!membersLine)
    throw new Error("Cargo.toml: [workspace] members not found");
  const dirs = [...membersLine[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);

  return dirs.flatMap((dir) => {
    const manifest = readFileSync(join(root, dir, "Cargo.toml"), "utf8");
    if (!/^version\.workspace = true/m.test(manifest)) return [];
    const name = manifest.match(/^name = "([^"]+)"/m);
    if (!name) throw new Error(`${dir}/Cargo.toml: no package name`);
    return [name[1]];
  });
};

/** The `[[package]]` header for one of our crates, up to its version value.
 *
 *  `\r?\n`, not `\n`: a Windows checkout has Cargo.lock in CRLF, and a
 *  `\n`-only pattern matches NOTHING there. It fails silently in both
 *  directions — the rewrite quietly changes no lines, and the check reports
 *  "absent" rather than a mismatch — so `version:set` appeared to succeed while
 *  leaving the lock at the old version, which is precisely the stale-lock state
 *  that dirties the worktree on every subsequent cargo run.
 */
const packageHead = (name) =>
  `\\[\\[package\\]\\]\\r?\\nname = "${name}"\\r?\\nversion = `;

/** Rewrite the version of each of OUR packages in Cargo.lock, and nothing else.
 *  Matching is anchored to a `[[package]]` block's own name, so a third-party
 *  crate that happens to sit at the same version is never touched. */
const lockVersions = (lock, crates) =>
  crates.reduce(
    (acc, name) =>
      acc.replace(
        new RegExp(`(${packageHead(name)})"[^"]+"`),
        (_, head) => `${head}"${arg}"`,
      ),
    lock,
  );

/** What Cargo.lock currently claims for each of our packages. */
const lockVersionsSeen = (lock, crates) =>
  crates.map((name) => {
    const m = lock.match(new RegExp(`${packageHead(name)}"([^"]+)"`));
    return [`${CARGO_LOCK} (${name})`, m ? m[1] : "absent"];
  });

if (arg === "--check") {
  const want = readJson("package.json").version;
  const seen = [];
  for (const p of PACKAGE_JSONS) seen.push([p, readJson(p).version]);
  seen.push([TAURI_CONF, readJson(TAURI_CONF).version]);
  seen.push([
    CARGO_TOML,
    cargoVersion(readFileSync(join(root, CARGO_TOML), "utf8")),
  ]);
  seen.push(
    ...lockVersionsSeen(
      readFileSync(join(root, CARGO_LOCK), "utf8"),
      workspaceCrates(),
    ),
  );
  seen.push([
    IOS_PROJECT,
    readFileSync(join(root, IOS_PROJECT), "utf8").match(
      /MARKETING_VERSION = ([^;]+);/,
    )[1],
  ]);
  seen.push([
    ANDROID_BUILD,
    readFileSync(join(root, ANDROID_BUILD), "utf8").match(
      /versionName "([^"]+)"/,
    )[1],
  ]);
  const bad = seen.filter(([, v]) => v !== want);
  for (const [p, v] of bad)
    console.error(`version mismatch: ${p} has ${v}, want ${want}`);
  if (bad.length > 0) process.exit(1);
  console.log(`all components at ${want}`);
  process.exit(0);
}

if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(arg)) {
  console.error(`not a semver: ${arg}`);
  process.exit(1);
}

for (const p of PACKAGE_JSONS.concat(TAURI_CONF)) {
  const path = join(root, p);
  const s = readFileSync(path, "utf8");
  // Surgical: replace only the top-level "version" line, preserving formatting.
  const next = s.replace(/^(\s*"version":\s*)"[^"]*"/m, `$1"${arg}"`);
  if (next === s && !s.includes('"version"')) {
    // package.json without a version field: insert after "name".
    writeFileSync(
      path,
      s.replace(/^(\s*"name":\s*"[^"]*",\n)/m, `$1  "version": "${arg}",\n`),
    );
  } else {
    writeFileSync(path, next);
  }
  console.log(`${p} -> ${arg}`);
}

const cargoPath = join(root, CARGO_TOML);
const cargo = readFileSync(cargoPath, "utf8");
writeFileSync(
  cargoPath,
  cargo.replace(
    /(\[workspace\.package\][^[]*?version = )"[^"]+"/s,
    `$1"${arg}"`,
  ),
);
console.log(`${CARGO_TOML} [workspace.package] -> ${arg}`);

const crates = workspaceCrates();
const lockPath = join(root, CARGO_LOCK);
writeFileSync(lockPath, lockVersions(readFileSync(lockPath, "utf8"), crates));
console.log(`${CARGO_LOCK} -> ${arg} (${crates.join(", ")})`);

// Native packaging versions follow the same global release number.
const nativeNumber = arg.split("-")[0];
const [major, minor, patch] = nativeNumber.split(".").map(Number);
const buildNumber = major * 1000000 + minor * 1000 + patch;
const iosPath = join(root, IOS_PROJECT);
writeFileSync(
  iosPath,
  readFileSync(iosPath, "utf8")
    .replace(/MARKETING_VERSION = [^;]+;/g, `MARKETING_VERSION = ${arg};`)
    .replace(
      /CURRENT_PROJECT_VERSION = \d+;/g,
      `CURRENT_PROJECT_VERSION = ${buildNumber};`,
    ),
);
const androidPath = join(root, ANDROID_BUILD);
writeFileSync(
  androidPath,
  readFileSync(androidPath, "utf8")
    .replace(/versionName "[^"]+"/, `versionName "${arg}"`)
    .replace(/versionCode \d+/, `versionCode ${buildNumber}`),
);
