import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { isMain } from "./is-main.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const assignment = /^(?:let|const|var) (?:mut )?\w+[^;]*=\s*.+;$/;
const call = /^(?:await )?[\w$]+(?:(?:\.|::)[\w$]+)*\(.*\);$/;
const returned = /^return(?:\s+[\w$.]+(?:\(.*\))?)?;$/;
const fixLog =
  /^(?:(?:hot)?fix(?:ed)?|bugfix)(?:\s+(?:in )?(?:PR )?#\d+)?[.:]$/i;
const fixHeading =
  /^(?:fix|bugfix|hotfix|fix notes|fix log|fixed in PR #\d+):/i;
const disabled = /^\s*(?:\/\/(?![!/])\s*(.+)|\/\*(?!\*)\s*(.+?)\s*\*\/)\s*$/;
const setter = /^set([A-Z]\w*)\((true|false)\);?$/;
const words = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

export function check(text) {
  const issues = [];
  const lines = text.split(/\r?\n/);
  lines.forEach((line, i) => {
    const match = line.match(disabled);
    const body = (match?.[1] ?? match?.[2])?.trim();
    if (!body) return;
    if (fixLog.test(body) || fixHeading.test(body)) {
      issues.push([i + 1, "Keep routine fix history in the PR."]);
      return;
    }
    if (assignment.test(body) || call.test(body) || returned.test(body)) {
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

function sources() {
  return execFileSync(
    "git",
    [
      "ls-files",
      "-z",
      "--cached",
      "--others",
      "--exclude-standard",
      "--",
      "apps",
      "packages",
      "crates",
      "scripts",
    ],
    { cwd: root, encoding: "utf8", windowsHide: true },
  ).split("\0");
}

const generated = [
  /(^|\/)(node_modules|build|dist|dist-probe|target|vendor|Pods|\.build)\//,
  /^apps\/mobile\/android\/(app\/src\/main\/assets\/public|capacitor-[^/]+)\//,
  /^apps\/mobile\/ios\/App\/App\/public\//,
];

export function scanComments(
  paths = sources(),
  read = (path) => readFileSync(join(root, path), "utf8"),
) {
  const problems = [];
  for (const path of paths) {
    if (generated.some((re) => re.test(path))) continue;
    if (!/\.(?:[cm]?[jt]sx?|rs|kts?|swift|java)$/.test(path)) continue;
    let text;
    try {
      text = read(path);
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
