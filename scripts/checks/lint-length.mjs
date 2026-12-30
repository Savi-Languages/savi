import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { isMain } from "../is-main.mjs";
import { gitFiles } from "./lint-files.mjs";
import { LIMIT, language, violation } from "./code-lines.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));

export function scanLength({ includeUntracked = false } = {}) {
  const errors = [];
  let checked = 0;
  for (const path of gitFiles(root, { includeUntracked })) {
    if (!language(path)) continue;
    const file = join(root, path);
    if (!existsSync(file)) continue; // An unstaged deletion.
    const issue = violation(path, readFileSync(file, "utf8"));
    if (issue) errors.push(issue);
    checked++;
  }
  return { checked, errors };
}

if (isMain(import.meta.url)) {
  const { checked, errors } = scanLength({ includeUntracked: true });
  console.log(
    "Checked " + checked + " source files against " + LIMIT + " lines.",
  );
  if (errors.length) {
    console.error(errors.join("\n"));
    process.exitCode = 1;
  }
}
