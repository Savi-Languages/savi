#!/usr/bin/env node
// Inside a template literal, `" + "` is text the model reads.
//
// This exists because the 80-column sweep put it there. `split-strings.mjs`
// splits a long string into adjacent literals joined by `+`, which is
// byte-identical in expression position and nonsense inside backticks — and
// its scanner tracked quote state per LINE, so in a multi-line template it
// read the `"` of a JSON key as a delimiter. The planner's prompt carried
// this for several commits:
//
//   "goal": "<what YOU — addressing the learner — are trying to achieve, " +
//     "English. ONE sentence, at most 20 words — …>",
//
// The model was being shown an example of the JSON to reply with, and the
// example was not JSON. Nothing failed, nothing logged, and no test could
// see it: every test asserted `toContain` on a fragment, and the fragments
// were all still there.
//
// So the guard is structural. A prompt is content, and content needs a
// check that does not depend on anyone remembering which tool is safe for
// which kind of quote.
//
//   node scripts/template-integrity.mjs

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, extname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const EXTENSIONS = [".ts", ".tsx", ".mjs", ".js"];

/**
 * The content of every template literal, with `${…}` elided.
 *
 * A scanner, not a parser, and file-level rather than line-level — which
 * is the whole point: the bug it looks for comes from losing the enclosing
 * backtick across a newline.
 */
export function templateLiterals(src) {
  const found = [];
  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i];
    // A comment can hold anything, including an example of the bug.
    if (c === "/" && src[i + 1] === "/") {
      const nl = src.indexOf("\n", i);
      if (nl < 0) break;
      i = nl;
      continue;
    }
    if (c === "/" && src[i + 1] === "*") {
      const close = src.indexOf("*/", i + 2);
      if (close < 0) break;
      i = close + 2;
      continue;
    }
    if (c === '"' || c === "'") {
      i++;
      while (i < n && src[i] !== c) i += src[i] === "\\" ? 2 : 1;
      i++;
      continue;
    }
    if (c === "`") {
      const at = ++i;
      let text = "";
      while (i < n) {
        if (src[i] === "\\") {
          text += src[i] + src[i + 1];
          i += 2;
          continue;
        }
        if (src[i] === "$" && src[i + 1] === "{") {
          const from = i + 2;
          let depth = 1;
          i += 2;
          while (i < n && depth > 0) {
            if (src[i] === "{") depth++;
            else if (src[i] === "}") depth--;
            i++;
          }
          // An interpolation is code, so its own text is not prompt text —
          // but a template INSIDE it is. `planner.ts` builds its task block
          // from a ternary whose branches are both templates, which is
          // exactly the shape this would otherwise skip.
          const inner = src.slice(from, Math.max(from, i - 1));
          for (const t of templateLiterals(inner)) {
            found.push({ at: from + t.at, text: t.text });
          }
          text += "\u0000";
          continue;
        }
        if (src[i] === "`") break;
        text += src[i++];
      }
      found.push({ at, text });
      i++;
      continue;
    }
    i++;
  }
  return found;
}

/** The signature: a quote, `+`, a newline, and a quote resuming. */
export const CONCAT_IN_TEMPLATE = /"[ \t]*\+[ \t]*\r?\n[ \t]*"/;

export function offences(src) {
  return templateLiterals(src)
    .filter((t) => CONCAT_IN_TEMPLATE.test(t.text))
    .map((t) => ({
      line: src.slice(0, t.at).split("\n").length,
      sample: (t.text.match(/.{0,50}"[ \t]*\+[ \t]*\r?\n[ \t]*".{0,50}/s) ??
        [])[0],
    }));
}

export function isChecked(path) {
  if (!EXTENSIONS.includes(extname(path))) return false;
  // This file names the bug in its own comments, and the test feeds it
  // fixtures; both would report themselves.
  return !/^scripts\/template-integrity(\.test)?\.mjs$/.test(path);
}

function main() {
  const files = execFileSync("git", ["ls-files", "-z"], {
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  })
    .split("\0")
    .filter((p) => p !== "" && isChecked(p));

  let bad = 0;
  for (const path of files) {
    for (const o of offences(readFileSync(resolve(ROOT, path), "utf8"))) {
      bad++;
      console.error(`${path}:${o.line}: concatenation inside a template`);
      if (o.sample) console.error(`    ${JSON.stringify(o.sample)}`);
    }
  }
  if (bad > 0) {
    console.error(
      `\n${bad} template literal(s) contain \`" + "\`, which is TEXT ` +
        `inside backticks.\nUse scripts/wrap-template-lines.mjs (a \`\\\` ` +
        `continuation) for these, not split-strings.mjs.`,
    );
    return 1;
  }
  console.log(`template integrity ok: ${files.length} files`);
  return 0;
}

if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) {
  process.exit(main());
}
