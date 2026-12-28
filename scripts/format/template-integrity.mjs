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
//   node scripts/format/template-integrity.mjs

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, extname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isMain } from "../is-main.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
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
  /** The last significant character before `i` — what decides whether a
   *  `/` divides or opens a regex. */
  let prev = "";
  /** …and the word it ends, for `return /x/`. */
  let prevWord = "";
  while (i < n) {
    const c = src[i];
    if (/\s/.test(c)) {
      i++;
      continue;
    }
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
    // A regex literal can hold any quote or backtick, and reading one as a
    // string start lost the scanner's place: it then skipped every template
    // after it (`SECOND_PERSON_RULE` in person.ts, 19 of 21 in drive.ts).
    // A `/` opens a regex where a VALUE cannot end, the same rule a parser
    // uses: after an operator, an opening bracket, a comma, or a keyword.
    if (
      c === "/" &&
      (prev === "" ||
        "(,=:[!&|?{};+-*%<>~^".includes(prev) ||
        /^(return|typeof|case|in|of|delete|void|throw|new|else|do)$/.test(
          prevWord,
        ))
    ) {
      i++;
      let inClass = false;
      while (i < n && src[i] !== "\n") {
        if (src[i] === "\\") {
          i += 2;
          continue;
        }
        if (src[i] === "[") inClass = true;
        else if (src[i] === "]") inClass = false;
        else if (src[i] === "/" && !inClass) break;
        i++;
      }
      i++;
      while (i < n && /[a-z]/i.test(src[i])) i++;
      prev = "/";
      prevWord = "";
      continue;
    }
    // A quote straight after a letter is not a string: in code a literal
    // cannot follow an identifier, and in JSX text it is an apostrophe —
    // `You'll`, which opened a phantom string and hid the rest of the file.
    if (c === "'" && /[\p{L}\p{N}]/u.test(src[i - 1] ?? "")) {
      i++;
      continue;
    }
    if (c === '"' || c === "'") {
      i++;
      while (i < n && src[i] !== c) i += src[i] === "\\" ? 2 : 1;
      i++;
      prev = '"';
      prevWord = "";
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
      prev = "`";
      prevWord = "";
      continue;
    }
    if (/[\p{L}\p{N}_$]/u.test(c)) {
      const word = /^[\p{L}\p{N}_$]+/u.exec(src.slice(i))[0];
      prev = word[word.length - 1];
      prevWord = word;
      i += word.length;
      continue;
    }
    prev = c;
    prevWord = "";
    i++;
  }
  return found;
}

/** The signature: a quote, `+`, a newline, and a quote resuming. */
export const CONCAT_IN_TEMPLATE = /"[ \t]*\+[ \t]*\r?\n[ \t]*"/;

/**
 * The OTHER signature: a newline pushed into an inline JSON example.
 *
 * `wrap-args.mjs` breaks comma lists, and inside a template the "list" is the
 * example object a model is shown — `Reply as JSON: {"say": "…",⏎   "why":`.
 * That hit `character.ts`, `correction.ts` and `debrief.ts`, and the check
 * above could not see it: there is no `+` in it. What marks it is a line
 * that OPENS an object or array inline, with its first key on the same line,
 * leaves it open, and ends in a comma before an indented quote. A
 * deliberately pretty-printed example opens with `{` and a newline instead,
 * and an inline array closed on its own line is not a break at all.
 */
export function injectedNewline(text) {
  const lines = text.split("\n");
  for (let i = 0; i + 1 < lines.length; i++) {
    const line = lines[i];
    if (!/,[ \t]*\r?$/.test(line) || !/^[ \t]+"/.test(lines[i + 1])) {
      continue;
    }
    let depth = 0;
    let opensInline = false;
    let quoted = false;
    for (let j = 0; j < line.length; j++) {
      const c = line[j];
      if (c === "\\") {
        j++;
        continue;
      }
      if (c === '"') quoted = !quoted;
      if (quoted) continue;
      if (c === "{" || c === "[") {
        depth++;
        if (line[j + 1] === '"') opensInline = true;
      } else if ((c === "}" || c === "]") && depth > 0) depth--;
    }
    if (opensInline && depth > 0) return `${line}\n${lines[i + 1]}`;
  }
  return null;
}

export function offences(src) {
  const line = (t) => src.slice(0, t.at).split("\n").length;
  const out = [];
  for (const t of templateLiterals(src)) {
    if (CONCAT_IN_TEMPLATE.test(t.text)) {
      out.push({
        line: line(t),
        kind: "concatenation inside a template",
        sample: (t.text.match(/.{0,50}"[ \t]*\+[ \t]*\r?\n[ \t]*".{0,50}/s) ??
          [])[0],
      });
    }
    const broken = injectedNewline(t.text);
    if (broken) {
      out.push({
        line: line(t),
        kind: "newline pushed into an inline JSON example",
        sample: broken,
      });
    }
  }
  return out;
}

export function isChecked(path) {
  if (!EXTENSIONS.includes(extname(path))) return false;
  // This file names the bug in its own comments, and the test feeds it
  // fixtures; both would report themselves.
  return !/^scripts\/format\/template-integrity(\.test)?\.mjs$/.test(path);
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
      console.error(`${path}:${o.line}: ${o.kind}`);
      if (o.sample) console.error(`    ${JSON.stringify(o.sample)}`);
    }
  }
  if (bad > 0) {
    console.error(
      `\n${bad} template literal(s) changed as TEXT: inside backticks a ` +
        `\`" + "\` or a line break is part of what the model reads.\nUse ` +
        `scripts/format/wrap-template-lines.mjs (a \`\\\` continuation), ` +
        `not split-strings.mjs or wrap-args.mjs.`,
    );
    return 1;
  }
  console.log(`template integrity ok: ${files.length} files`);
  return 0;
}

if (isMain(import.meta.url)) {
  process.exit(main());
}
