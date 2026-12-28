import { readFileSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { isMain } from "../is-main.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const hosts = ["apps/web", "apps/mobile", "apps/desktop"];
const desktop = "apps/desktop/src-tauri/";
const storage = {
  api: ["savi.baseUrl", "savi.token"],
  nowPlaying: ["savi.now-playing:"],
  episodeCache: ["savi-episode-"],
  playbackPosition: ["savi.pos:", "savi.pos.u:"],
  targetWordsCache: ["savi.target-words.v1"],
};
export function platformIssues(read, files) {
  const errors = [];
  const check = (condition, message) => {
    if (!condition) errors.push(message);
  };
  const js = read("pnpm-lock.yaml").match(
    /['"]@tauri-apps\/api['"]:\s+specifier: [^\n]+\s+version: (\d+\.\d+)\./,
  )?.[1];
  const rs = read("Cargo.lock").match(
    /^name = "tauri"\s+version = "(\d+\.\d+)\./m,
  )?.[1];
  check(
    js && js === rs,
    "Tauri minor versions differ or missing: " + js + " vs " + rs,
  );
  check(
    /^resolver\s*=\s*"2"/m.test(read("Cargo.toml")),
    'Cargo.toml requires resolver = "2"',
  );
  check(
    /^tauri\s*=\s*\{[^}]*"tray-icon"/m.test(read(desktop + "Cargo.toml")),
    "Keep the Tauri tray-icon feature",
  );
  const config = JSON.parse(read(desktop + "tauri.conf.json"));
  check(config.identifier === "dev.leoncao.savi", "Desktop ID changed");
  const icons = config.bundle.icon;
  check(
    icons?.length && icons.every((file) => files.has(desktop + file)),
    "Desktop bundle needs tracked tray icons",
  );
  const [major, minor] = String(config.bundle.macOS?.minimumSystemVersion)
    .split(".")
    .map(Number);
  check(major > 10 || (major === 10 && minor >= 15), "macOS minimum < 10.15");
  const mobile = read("apps/mobile/capacitor.config.ts");
  for (const name of [
    "com.savilanguages.mobile",
    "com.savilanguages.mobile.qa",
  ])
    check(mobile.includes(JSON.stringify(name)), "Missing app ID " + name);
  for (const [module, keys] of Object.entries(storage)) {
    const text = read("packages/ui/src/lib/" + module + ".ts");
    const values = new Set(
      [...text.matchAll(/^\s*(?:export )?const \w+\s*=\s*"([^"]+)"/gm)].map(
        (match) => match[1],
      ),
    );
    for (const key of keys)
      check(values.has(key), "Storage key changed: " + key);
  }
  for (const path of [...hosts, "packages/shared", "packages/ui"]) {
    const pkg = JSON.parse(read(path + "/package.json"));
    check(pkg.name === "@savi/" + path.split("/")[1], path + " renamed");
    if (!hosts.includes(path)) continue;
    const deps = { ...pkg.dependencies, ...pkg.devDependencies };
    for (const key of ["tailwindcss", "@tailwindcss/vite"])
      check(/^[~^]?4\./.test(deps[key]), path + " needs v4 " + key);
    check(
      read(path + "/vite.config.ts").includes("@tailwindcss/vite"),
      path + " missing Tailwind Vite plugin",
    );
  }
  const legacy = /^(tailwind|postcss)\.config\./;
  for (const path of files) {
    const dir = path.slice(0, path.lastIndexOf("/"));
    if (
      (!path.includes("/") || [...hosts, "packages/ui"].includes(dir)) &&
      legacy.test(path.split("/").pop())
    )
      errors.push(path + ": use the Tailwind v4 Vite plugin");
    if (
      /^(crates\/savi-daemon|apps\/desktop\/src-tauri)\/src\/.*\.rs$/.test(path)
    )
      errors.push(...processIssues(path, read(path)));
  }
  return errors;
}

export function processIssues(path, text) {
  const source = text.replace(/\/\/[^\n]*/g, "");
  const errors = [];
  for (const match of source.matchAll(/\bCommand\s*::\s*new\s*\(\s*([^)]+)/g)) {
    if (
      path === "crates/savi-daemon/src/proc.rs" &&
      match[1].trim() === "program"
    )
      continue;
    errors.push(path + ": launch runtime tools via proc::tool");
  }
  if (path.endsWith("/ambient.rs")) {
    const outbound = /\b(?:reqwest|ureq|TcpStream|UdpSocket|upload)\b/;
    const save = /\b(?:fs::write|File::create|WavWriter::create)\b/;
    if (outbound.test(source) || save.test(source))
      errors.push(path + ": keep raw ambient capture local and in memory");
  }
  if (/\btool\s*\(\s*"(date|pkill)"/.test(source))
    errors.push(path + ": avoid Unix-only commands");
  return errors;
}

export function scanPlatform() {
  const files = new Set(
    execFileSync(
      "git",
      ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
      { cwd: root, encoding: "utf8", maxBuffer: 8388608 },
    )
      .split("\0")
      .filter((p) => p && existsSync(root + p)),
  );
  return platformIssues((p) => readFileSync(root + p, "utf8"), files);
}
if (isMain(import.meta.url)) {
  const issues = scanPlatform();
  if (issues.length) throw Error(issues.join("\n"));
}
