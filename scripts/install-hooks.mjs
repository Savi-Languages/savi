import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isMain } from "./is-main.mjs";

// No branch-specific Git config. An older checkout can still commit.
const hook = [
  "#!/bin/sh",
  "set -eu",
  "if test -f scripts/verify.mjs; then",
  "  node scripts/verify.mjs --staged",
  "fi",
  "",
].join("\n");

export function install(cwd) {
  if (!existsSync(join(cwd, ".git"))) return;
  const path = execFileSync(
    "git",
    ["rev-parse", "--path-format=absolute", "--git-path", "hooks/pre-commit"],
    { cwd, encoding: "utf8", windowsHide: true },
  ).trim();
  const common = execFileSync(
    "git",
    ["rev-parse", "--path-format=absolute", "--git-common-dir"],
    { cwd, encoding: "utf8", windowsHide: true },
  ).trim();
  if (join(common, "hooks", "pre-commit") !== join(path) || existsSync(path)) {
    if (!existsSync(path) || readFileSync(path, "utf8") !== hook)
      console.warn("Existing Git hooks retained. Add pnpm verify --staged.");
    return;
  }
  try {
    writeFileSync(path, hook, { flag: "wx", mode: 0o755 });
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
  }
}
if (isMain(import.meta.url) && !process.env.CI) install(process.cwd());
