import { createRequire } from "node:module";
import { basename, extname } from "node:path";

export const LIMIT = 500;
const require = createRequire(import.meta.url);
const grammars = new Map();
for (const [name, extensions] of Object.entries({
  typescript: "ts mts cts",
  javascript: "js mjs cjs",
  tsx: "tsx",
  jsx: "jsx",
  rust: "rs",
  java: "java",
  kotlin: "kt kts",
  swift: "swift",
  groovy: "gradle groovy",
  c: "c h",
  cpp: "cpp hpp cc cxx",
  objectivec: "m mm",
  python: "py",
  sql: "sql",
  css: "css",
  scss: "scss",
  markup: "html htm",
  bash: "sh bash zsh",
  powershell: "ps1 psm1",
  batch: "bat cmd",
  yaml: "yaml yml",
  toml: "toml",
})) {
  for (const ext of extensions.split(" ")) grammars.set("." + ext, name);
}

// A width exemption (for example the extension) is not a size exemption.
export function language(path) {
  if (
    /(^|\/)(node_modules|vendor|third_party|generated|dist|target)\//.test(path)
  )
    return;
  if (/\.(min|generated|gen)\./.test(path)) return;
  const name = basename(path);
  if (/^(gradlew(\.bat)?|pnpm-lock\.yaml)$/.test(name)) return;
  if (name === "Dockerfile") return "docker";
  if (name === "Makefile") return "makefile";
  if (path.startsWith("apps/extension/scripts/") && !extname(name))
    return "bash";
  return grammars.get(extname(name).toLowerCase());
}

// Retain newlines inside comments so code on either side still counts.
// Prism returns nested tokens for JSX, string interpolation and markup.
function uncomment(token) {
  if (typeof token === "string") return token;
  if (Array.isArray(token)) return token.map(uncomment).join("");
  const text = uncomment(token.content);
  return /(^|-)comment$/.test(token.type) ? text.replace(/[^\n]/g, "") : text;
}

// JSX wraps comments in an otherwise empty expression. Drop only the
// surrounding braces next to a real comment token, never text in a string.
function stripJsxCommentBraces(tokens) {
  for (const [i, token] of tokens.entries()) {
    if (token.type !== "comment") continue;
    let open = i - 1;
    let close = i + 1;
    while (typeof tokens[open] === "string" && !tokens[open].trim()) open--;
    while (typeof tokens[close] === "string" && !tokens[close].trim()) close++;
    if (tokens[open]?.content === "{" && tokens[close]?.content === "}") {
      tokens[open] = tokens[close] = "";
    }
  }
}

export function codeLines(lang, text) {
  // Native verification imports the audit without a pnpm install.
  const prism = require("prismjs");
  if (!prism.languages[lang]) require("prismjs/components/")(lang);
  const grammar = prism.languages[lang];
  if (!grammar) throw Error("Missing line-count grammar for " + lang);
  const tokens = prism.tokenize(text.replace(/\r\n?/g, "\n"), grammar);
  if (lang === "tsx" || lang === "jsx") stripJsxCommentBraces(tokens);
  return uncomment(tokens)
    .split("\n")
    .filter((line) => line.trim()).length;
}

export function recommendation(path) {
  if (/(^|\/)(tests?|qa|fixtures)(\/|\.)|[._](tests?|spec)\./i.test(path))
    return "Group tests by behavior and share only fixture setup.";
  if (/\.[jt]sx$/.test(path))
    return "Extract a focused view and keep one owner for state and effects.";
  if (/\.(s?css|html)$/.test(path))
    return "Group styles or markup by component and preserve cascade order.";
  if (/\/(contract|types|messages)\./.test(path))
    return "Group related contracts by domain behind the same public API.";
  if (/\.(rs|swift|kt|java|cpp)$/.test(path))
    return "Keep the public API and move one capability to its own module.";
  if (path.startsWith("scripts/"))
    return "Separate argument handling, file access and pure checks.";
  return "Separate pure decisions from state, storage and platform I/O.";
}

// Short files cannot reach the first review band. Avoid parsing them.
export function reviewLines(path, text) {
  const lang = language(path);
  if (!lang || text.split(/\r\n?|\n/, 300).length < 300) return;
  return codeLines(lang, text);
}

export function violation(path, text, lines = reviewLines(path, text)) {
  if (lines === undefined || lines <= LIMIT) return;
  return (
    `${path} has ${lines} code lines (limit ${LIMIT}). ` +
    recommendation(path) +
    " See docs/development/engineering.md#file-size."
  );
}
