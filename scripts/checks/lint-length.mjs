import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { isMain } from "../is-main.mjs";
import { gitFiles } from "./lint-files.mjs";
import { LIMIT, language } from "./code-lines.mjs";
import { checkSize, parsePolicy, policyPath } from "./size-policy.mjs";

const repository = fileURLToPath(new URL("../../", import.meta.url));

export function scanLength({
  includeUntracked = false,
  root = repository,
} = {}) {
  const errors = [];
  const policy = parsePolicy(readFileSync(join(root, policyPath), "utf8"));
  const requests = [];
  let watch = 0;
  let review = 0;
  let checked = 0;
  for (const path of gitFiles(root, { includeUntracked })) {
    if (!language(path)) continue;
    const file = join(root, path);
    if (!existsSync(file)) continue; // An unstaged deletion.
    const request = policy.get(path);
    const { lines, error } = checkSize(
      path,
      readFileSync(file, "utf8"),
      request,
    );
    policy.delete(path);
    if (error) errors.push(error);
    else if (request) requests.push(path + " (" + lines + " lines)");
    else if (lines >= 400) review++;
    else if (lines >= 300) watch++;
    checked++;
  }
  for (const path of policy.keys())
    errors.push(policyPath + ": missing source file " + path);
  return { checked, errors, requests, watch, review };
}

if (isMain(import.meta.url)) {
  const { checked, errors, requests, watch, review } = scanLength({
    includeUntracked: true,
  });
  console.log(
    "Checked " + checked + " source files against " + LIMIT + " lines.",
  );
  console.log("300–399 lines:", watch, "| 400–500 lines:", review);
  for (const request of requests)
    console.warn("Check independent PR approval for " + request);
  if (errors.length) {
    console.error(errors.join("\n"));
    process.exitCode = 1;
  }
}
