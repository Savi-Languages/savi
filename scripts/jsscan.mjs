// Finding the end of a JavaScript regex literal, for scripts that rewrite
// lines and must not rewrite inside one.
//
// This exists because `/^(.*?)\s*S\s*(\d{1,2})\s*E\s*(\d{1,3})(.*)$/i` got a
// newline inserted after `{1,` — a comma that looked like an argument
// separator to a line-wrapper that knew about strings and brackets but not
// about regexes. Typecheck caught it ("unterminated regular expression
// literal"), and a regex also happily holds quotes (`/["']/`), which is the
// same trap for anything hunting string literals.
//
// Telling `/` as division from `/` as a regex start cannot be done without
// context — it is the classic JavaScript lexing ambiguity. The rule below
// looks at the previous significant character, which is what every
// hand-written JS lexer does, and errs toward CALLING IT A REGEX: a wrapper
// that skips a division expression leaves a long line alone, while one that
// mistakes a regex for division corrupts code.

/** Characters after which a `/` begins a regex rather than dividing. */
const BEFORE_REGEX = new Set([
  "(",
  ",",
  "=",
  ":",
  "[",
  "!",
  "&",
  "|",
  "?",
  "{",
  "}",
  ";",
  "+",
  "-",
  "*",
  "%",
  "~",
  "^",
  "<",
  ">",
  "\n",
]);

/** Keywords after which the same is true. */
const KEYWORDS = new Set([
  "return",
  "typeof",
  "instanceof",
  "in",
  "of",
  "new",
  "delete",
  "void",
  "case",
  "do",
  "else",
  "yield",
  "await",
]);

/** Does the `/` at `i` open a regex literal? */
export function startsRegex(line, i) {
  if (line[i] !== "/") return false;
  // `//` and `/*` are comments, not regexes.
  if (line[i + 1] === "/" || line[i + 1] === "*") return false;
  let j = i - 1;
  while (j >= 0 && /\s/.test(line[j])) j -= 1;
  if (j < 0) return true;
  const prev = line[j];
  if (BEFORE_REGEX.has(prev)) return true;
  if (/[\w$)\]]/.test(prev)) {
    // An identifier, a number, or a closing bracket: division — unless the
    // identifier is actually a keyword.
    const word = /([A-Za-z_$]+)$/.exec(line.slice(0, j + 1));
    return word ? KEYWORDS.has(word[1]) : false;
  }
  return true;
}

/**
 * Index just past the regex literal starting at `i` (flags included), or -1
 * if it does not terminate on this line.
 *
 * A `/` inside a `[…]` character class is literal, which is why the class
 * depth is tracked rather than just scanning for the next slash.
 */
export function endOfRegex(line, i) {
  let j = i + 1;
  let inClass = false;
  while (j < line.length) {
    const c = line[j];
    if (c === "\\") {
      j += 2;
      continue;
    }
    if (inClass) {
      if (c === "]") inClass = false;
      j += 1;
      continue;
    }
    if (c === "[") {
      inClass = true;
      j += 1;
      continue;
    }
    if (c === "/") {
      j += 1;
      while (j < line.length && /[a-z]/.test(line[j])) j += 1;
      return j;
    }
    j += 1;
  }
  return -1;
}

/**
 * If a regex literal starts at `i`, the index to continue scanning from;
 * otherwise `null`.
 *
 * An unterminated one returns the end of the line: a scanner that carried on
 * through the rest of a half-written regex would read its contents as code.
 */
export function skipRegex(line, i) {
  if (!startsRegex(line, i)) return null;
  const end = endOfRegex(line, i);
  return end === -1 ? line.length : end;
}
