import { execFileSync } from "node:child_process";

export function gitFiles(cwd, options = {}, paths = []) {
  const args = ["--cached"];
  if (options.includeUntracked) args.push("--others", "--exclude-standard");
  return execFileSync("git", ["ls-files", "-z", ...args, "--", ...paths], {
    cwd,
    encoding: "utf8",
    windowsHide: true,
  })
    .split("\0")
    .filter(Boolean);
}
