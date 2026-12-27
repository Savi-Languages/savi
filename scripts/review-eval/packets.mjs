// Build private, disposable review inputs from the checked-out UI sources.
// Keep this file and packets.test.mjs outside the reviewer's context.
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const base = new URL("../../packages/ui/src/lib/", import.meta.url);

const edits = {
  readingMarks: [
    [
      "dirty",
      "position === state.position && !state.dirty.length && !dirty.size",
      "position === state.position && dirty.size === state.dirty.length",
    ],
    [
      "stamp",
      "Math.max(...value.map(([, time]) => Math.abs(time)))",
      "Math.abs(Math.max(...value.map(([, time]) => time)))",
    ],
    ["writer", "writer = source;", "writer = local.writer;"],
  ],
  readingTextSelection: [
    [
      "offset",
      'const offset = chars.slice(0, start).join("").length;',
      "const offset = text.length === chars.length ? start : " +
        "text.indexOf(selected, start);",
    ],
    [
      "match",
      "return at === offset && token.text === selected;",
      "return at === offset && token.text.startsWith(selected);",
    ],
  ],
  sidecarSync: [
    [
      null,
      "const mid = (lo + hi) >> 1;",
      "const mid = lo + Math.floor((hi - lo) / 2);",
      3,
    ],
  ],
  readingExpression: [
    [
      null,
      'covered.map((t) => t.text).join("") === text',
      'covered.reduce((s, token) => s + token.text, "") === text',
    ],
  ],
};

export const faults = Object.values(edits)
  .flat()
  .map(([id]) => id)
  .filter(Boolean);

export function render(name, variant) {
  const path = new URL(name + ".ts", base);
  // Resolve this runtime import explicitly for Node's TS loader.
  let code = readFileSync(path, "utf8")
    .replaceAll("\r", "")
    .replace('from "./readingExpression"', 'from "./readingExpression.ts"');
  for (const [id, from, to, count = 1] of edits[name]) {
    if (code.split(from).length !== count + 1)
      throw Error("Stale fixture in " + name + " / " + id);
    if (variant === "after" || (id && variant === id))
      code = code.replaceAll(from, () => to);
  }
  return code;
}

export function build(directory, variants = ["before", "after"]) {
  const pending = variants.flatMap((v) =>
    Object.keys(edits).map((n) => [v, n, render(n, v)]),
  );
  // Never write into an existing directory.
  mkdirSync(directory);
  writeFileSync(join(directory, "package.json"), '{"type":"module"}\n');
  for (const variant of variants) mkdirSync(join(directory, variant));
  for (const [variant, name, body] of pending) {
    writeFileSync(join(directory, variant, name + ".ts"), body, { flag: "wx" });
  }
}

export async function withSnapshots(run) {
  const root = mkdtempSync(join(tmpdir(), "study-review-"));
  try {
    const dir = join(root, "cards");
    build(dir, ["before", "after", ...faults]);
    return await run(dir);
  } finally {
    // Only the newly allocated temporary directory belongs to this run.
    if (resolve(root, "..") !== resolve(tmpdir()))
      throw Error("Unexpected temporary path");
    rmSync(root, { recursive: true });
  }
}

if (
  process.argv[1] &&
  pathToFileURL(resolve(process.argv[1])).href === import.meta.url
) {
  const dir = process.argv[2];
  if (!dir) throw Error("Supply a new directory for review snapshots");
  build(resolve(dir));
}
