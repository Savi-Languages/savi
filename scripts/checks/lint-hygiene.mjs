import { execFileSync } from "node:child_process";
import { lstatSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { fileURLToPath } from "node:url";
import { gitFiles } from "./lint-files.mjs";
import { isMain } from "../is-main.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const guide = "docs/README.md";
const MiB = 1024 ** 2;
const tutorials = new Map([
  ["apps/extension/docs/static/video/asbplayer-1.mp4", 1],
  ["apps/extension/docs/static/video/asbplayer-2.mp4", 1],
  ["apps/extension/docs/static/video/asbplayer-3.mp4", 2],
  ["apps/extension/extension/public/assets/tutorial.mp4", 2],
]);
const budgets = new Map([
  ...tutorials,
  ["apps/extension/.yarn/releases/yarn-3.2.0.cjs", 3],
  ["apps/extension/docs/package-lock.json", 2],
  ["crates/savi-cloud/data/supersense-es.tsv", 2],
  ["crates/savi-core/data/lemmatization-de.txt", 9],
  ["crates/savi-core/data/lemmatization-es.txt", 11],
  ["crates/savi-core/data/lemmatization-fr.txt", 5],
  ["packages/ui/src/assets/reading-dictionary/jmdict-v1.bin", 9],
]);

const outputs = [
  /(^|\/)(dist([-._]\w+)*|out|build|coverage|node_modules|target)\//i,
  /(^|\/)(playwright-report|test-results|\.test-runtime|\.next|\.vite)\//i,
  /\.(apk|aab|ipa|dmg|msi|exe|tsbuildinfo|log|trace|webm|mp4)$/i,
  /\.(js|css|mjs)\.map$/i,
  /^\.claude\/integration-[^/]+\//,
  /^apps\/desktop\/public\/(vite|tauri)\.svg$/i,
];

const transient = [
  /(^|\/)(feature-plans?|plans?|fixes|qa-reports?)(\/|$)/,
  /(^|[-/])(plan|fix|fixes|fix-notes|qa-report|postmortem-notes)(-|$)/,
  /(^|[-/])pr-?\d+(-|$)/,
  /(^|[-/])(bugfix|hotfix|changelog-entry)(-|$)/,
];

const blog = /^apps\/extension\/docs\/blog\/[^/]+\.mdx?$/;
const adjacent = [
  /^\.github\/ISSUE_TEMPLATE\/[^/]+\.md$/,
  /^apps\/extension\/CONTRIBUTING\.md$/,
  blog,
  // Docusaurus generates its sidebar directly from this directory.
  /^apps\/extension\/docs\/docs\/.+\.mdx?$/,
  /^apps\/extension\/(docs\/)?LICENSE\.md$/,
  /^(AGENTS|CLAUDE|CHANGELOG|CONTRIBUTING|LICENSE|SECURITY)\.md$/,
  /^\.github\/pull_request_template\.md$/,
  /^\.agents\/skills\/[^/]+\/SKILL\.md$/,
  /^crates\/[^/]+\/(.+\/)?data\/[^/]+-ATTRIBUTION\.md$/,
  /^(?!docs\/)(.*\/)?README\.md$/,
];

function targets(file, line) {
  const paths = [];
  line = line.replace(/`[^`]*`/g, "");
  for (const [, raw] of line.matchAll(/\]\(\s*<?([^\s#?)>]+)/g)) {
    if (/^([a-z]+:|\/|\$)/i.test(raw)) continue;
    let name;
    try {
      name = decodeURIComponent(raw);
    } catch {
      name = raw;
    }
    paths.push(posix.join(posix.dirname(file), name).replace(/\/$/, ""));
  }
  return paths;
}

function checkDocs(docs, files, errors) {
  const known = new Set(files);
  for (const file of files) {
    let dir = posix.dirname(file);
    while (!known.has(dir)) {
      known.add(dir);
      dir = posix.dirname(dir);
    }
  }
  const owned = new Set([guide]);
  const links = new Map();
  for (const [file, text] of docs) {
    const refs = new Set();
    links.set(file, refs);
    let fence;
    let title;
    for (const [i, line] of text.split(/\r?\n/).entries()) {
      const mark = line.match(/^ {0,3}(```+|~~~+)/)?.[1];
      if (fence) {
        if (mark?.startsWith(fence)) fence = undefined;
        continue;
      }
      if (mark) {
        fence = mark;
        continue;
      }
      if (!title && /^# +/.test(line)) {
        title = line;
        if (/\b(plan|fix log|qa report)\s*$/i.test(title))
          errors.push(file + ": move temporary work to a PR or issue.");
      }
      for (const path of targets(file, line)) {
        refs.add(path);
        const route =
          file.startsWith("apps/extension/docs/") &&
          path.startsWith("apps/extension/docs/docs/") &&
          (docs.has(path + ".md") || docs.has(path + ".mdx"));
        if (!known.has(path) && !route)
          errors.push(file + ":" + (i + 1) + ": missing path " + path);
      }
      if (file !== guide || !line.startsWith("|")) continue;
      const [, owner, purpose, pages] = line.split("|").map((s) => s.trim());
      if (!pages || !purpose || /^(TODO|TBD|none|-+)$/i.test(purpose)) continue;
      const [path] = targets(file, owner);
      if (
        !path ||
        !known.has(path) ||
        (!/^(apps|packages|crates|scripts|\.github)\//.test(path) &&
          path !== "scripts")
      )
        continue;
      for (const page of targets(file, pages)) owned.add(page);
    }
  }
  for (const [file, text] of docs) {
    const starter = /^This template (should help get you|provides a minimal)/im;
    if (file.endsWith("README.md") && starter.test(text))
      errors.push(file + ": replace starter copy with package guidance.");
    const stem = file
      .toLowerCase()
      .replace(/\.(md|mdx|markdown)$/, "")
      .replace(/[ _]+/g, "-");
    const dated = /(^|[-/])\d{4}-\d\d-\d\d(-|$)/.test(stem);
    if (
      transient.some((re) => re.test(stem)) ||
      (dated &&
        !blog.test(file) &&
        !stem.endsWith("-design") &&
        !text.includes("> **Historical evidence."))
    )
      errors.push(file + ": keep temporary plans and reports in the PR.");
    if (adjacent.some((re) => re.test(file))) continue;
    const section = file.match(/^docs\/(cloud-api|daemon-api|database)\//);
    const index = section && section[0] + "README.md";
    if (section && file !== index) {
      if (!links.get(index)?.has(file))
        errors.push(file + ": add an entry to " + index);
    } else if (!owned.has(file)) {
      errors.push(file + ": list owner, purpose and page in " + guide);
    }
  }
}

export function inspect(entries, ignored = []) {
  const errors = ignored.map((path) => path + ": tracked despite .gitignore");
  const docs = new Map();
  const files = new Set();
  for (const { path, size, text } of entries) {
    files.add(path);
    if (!tutorials.has(path) && outputs.some((re) => re.test(path)))
      errors.push(path + ": keep generated output out of Git.");
    const cap = budgets.get(path) ?? 1;
    if (size > cap * MiB)
      errors.push(path + ": exceeds " + cap + " MiB. Review asset delivery.");
    if (text !== undefined) docs.set(path, text);
  }
  checkDocs(docs, files, errors);
  return errors;
}

export function scanHygiene(cwd = root, options = {}) {
  const list = (...args) =>
    execFileSync("git", ["ls-files", "-z", ...args], {
      cwd,
      encoding: "utf8",
      windowsHide: true,
    })
      .split("\0")
      .filter(Boolean);
  const entries = [];
  for (const path of gitFiles(cwd, options)) {
    const full = join(cwd, path);
    const stat = lstatSync(full, { throwIfNoEntry: false });
    if (!stat?.isFile()) continue;
    const entry = { path, size: stat.size };
    if (stat.size <= MiB && /\.(md|mdx|markdown)$/i.test(path))
      entry.text = readFileSync(full, "utf8");
    entries.push(entry);
  }
  return inspect(entries, list("-ci", "--exclude-per-directory=.gitignore"));
}

if (isMain(import.meta.url)) {
  const errors = scanHygiene(root, { includeUntracked: true });
  if (errors.length) {
    console.error(errors.join("\n"));
    process.exitCode = 1;
  }
}
