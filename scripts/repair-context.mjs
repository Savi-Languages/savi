import { spawnSync } from "node:child_process";

// A search hit is a lead. It cannot decide which client owns a rule.
export function boundary(path) {
  const [area, name, sub] = path.split("/");
  if (area === "apps" && name === "mobile") {
    if (["android", "ios", "native"].includes(sub)) {
      return "mobile/" + sub;
    }
  }
  if (area === "apps" && name === "desktop" && sub === "src-tauri") {
    return "desktop/native";
  }
  if (area === "apps") return name;
  if (area === "packages") return "shared/" + name;
  if (area === "crates") return "rust/" + name;
  return area === ".github" ? "deployment" : area;
}

export function context(root, target, symbol) {
  if (!/^[a-zA-Z_]\w+$/.test(symbol)) {
    throw Error("Use one identifier, e.g. VITE_SAVI_API_URL");
  }
  const result = spawnSync(
    "git",
    [
      "grep",
      "--no-color",
      "-n",
      "-I",
      "-F",
      "-w",
      "-o",
      "-e",
      symbol,
      "--",
      "apps/*/src/*",
      "apps/*/vite.config.ts",
      "apps/*/README.md",
      "apps/mobile/android/app/src/*",
      "apps/mobile/ios/App/App/*",
      "apps/mobile/native/*",
      "apps/desktop/src-tauri/src/*",
      "packages/*/src/*",
      "crates/*/src/*",
      ".github/workflows/*",
      ":(exclude)apps/mobile/native/vendor/*",
    ],
    { cwd: root, encoding: "utf8", windowsHide: true },
  );
  if (result.error) throw result.error;
  if (result.status === 1) {
    throw Error("No tracked source hits. Check aliases and indirect callers.");
  }
  if (result.status !== 0) throw Error(result.stderr || "Git search failed");

  const groups = new Map();
  for (const line of result.stdout.trimEnd().split(/\r?\n/)) {
    const [file, number] = line.split(":");
    if (/(^|\/)\.env(\.|$)/.test(file)) continue;
    const owner = boundary(file);
    if (!groups.has(owner)) groups.set(owner, new Map());
    const files = groups.get(owner);
    if (!files.has(file)) files.set(file, number);
  }

  if (!groups.size) throw Error("No tracked source hits");
  const local = boundary(target);
  const lines = [
    "Target: " + local + " (" + target + ")",
    "First hit per file. Verify ownership and compare a working caller.",
  ];
  for (const [owner, files] of groups) {
    const label = owner === local ? "Target" : "Reference only";
    lines.push(label + " — " + owner);
    for (const [file, number] of files) lines.push("  " + file + ":" + number);
  }
  return lines.join("\n");
}
