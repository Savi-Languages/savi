import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { isMain } from "./is-main.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const assignment = /^(?:let|const|var) (?:mut )?\w+[^;]*=\s*.+;$/;
const call = /^(?:await )?[\w$]+(?:(?:\.|::)[\w$]+)*\(.*\);$/;
const setter = /^set([A-Z]\w*)\((true|false)\);?$/;
const words = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

export function check(text) {
  const issues = [];
  const lines = text.split(/\r?\n/);
  lines.forEach((line, i) => {
    const body = line.match(/^\s*\/\/\s+(.+)/)?.[1].trim();
    if (!body) return;
    if (assignment.test(body) || call.test(body)) {
      issues.push([i + 1, "Remove disabled code or label a worked example."]);
      return;
    }
    const update = lines[i + 1]?.trim().match(setter);
    if (!update) return;
    const label = body
      .replace(/^set (?:the )?/i, "")
      .replace(/ (?:state )?to (true|false)\.?$/i, " $1");
    if (words(label) === words(update[1] + update[2])) {
      issues.push([i + 1, "Explain the reason or remove this restatement."]);
    }
  });
  return issues;
}

export function scanComments() {
  const paths = execFileSync(
    "git",
    [
      "ls-files",
      "-z",
      "--cached",
      "--others",
      "--exclude-standard",
      "--",
      "apps/*/src/*",
      "packages/*/src/*",
      "crates/*/src/*",
      "scripts/*",
      ":(exclude)apps/mobile/native/vendor/*",
    ],
    { cwd: root, encoding: "utf8", windowsHide: true },
  );
  const problems = [];
  for (const path of paths.split("\0")) {
    if (!/\.(?:[jt]sx?|mjs|rs|kt|swift|java)$/.test(path)) continue;
    let text;
    try {
      text = readFileSync(join(root, path), "utf8");
    } catch (e) {
      if (e.code === "ENOENT") continue;
      throw e;
    }
    for (const [line, message] of check(text)) {
      problems.push(path + ":" + line + ": " + message);
    }
  }
  return problems;
}

if (isMain(import.meta.url)) {
  const errors = scanComments();
  if (errors.length) {
    console.error(errors.join("\n"));
    process.exitCode = 1;
  }
}
