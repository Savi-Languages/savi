#!/usr/bin/env node
// The GLOBAL semver, fanned out from the root package.json to every component
// (except the asbplayer fork, which versions independently):
//
//   node scripts/set-version.mjs 0.2.0   # set everywhere
//   node scripts/set-version.mjs --check # verify everything matches (exit 1 if not)
//
// Touched files: root + workspace package.json "version", the Cargo workspace
// version ([workspace.package] — every crate inherits via version.workspace),
// and tauri.conf.json (the desktop bundle version). Rust code reads it as
// env!("CARGO_PKG_VERSION"); TS code can import its package.json. The cloud
// and daemon serve it at GET /v2/info.

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

const PACKAGE_JSONS = [
  "package.json",
  "apps/desktop/package.json",
  "apps/web/package.json",
  "packages/ui/package.json",
  "packages/shared/package.json",
];
const TAURI_CONF = "apps/desktop/src-tauri/tauri.conf.json";
const CARGO_TOML = "Cargo.toml";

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

if (arg === "--check") {
  const want = readJson("package.json").version;
  const seen = [];
  for (const p of PACKAGE_JSONS) seen.push([p, readJson(p).version]);
  seen.push([TAURI_CONF, readJson(TAURI_CONF).version]);
  seen.push([CARGO_TOML, cargoVersion(readFileSync(join(root, CARGO_TOML), "utf8"))]);
  const bad = seen.filter(([, v]) => v !== want);
  for (const [p, v] of bad) console.error(`version mismatch: ${p} has ${v}, want ${want}`);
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
    writeFileSync(path, s.replace(/^(\s*"name":\s*"[^"]*",\n)/m, `$1  "version": "${arg}",\n`));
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
