import { createHash } from "node:crypto";
import { language, LIMIT, reviewLines, violation } from "./code-lines.mjs";

// This file describes requests only. Approval comes from the PR review API.
export const policyPath = ".github/size-exceptions.json";
const categories = ["state-machine", "fixture", "declarative", "types"];
const fields = [
  "path",
  "lines",
  "category",
  "reason",
  "verification",
  "sha256",
];

function exactPath(path) {
  return (
    typeof path === "string" &&
    !/[\\:*?"<>|\x00-\x1f]/.test(path) &&
    path
      .split("/")
      .every((p) => p && p.trim() === p && p !== "." && p !== "..") &&
    language(path)
  );
}

function explanation(text) {
  return (
    typeof text === "string" &&
    text.trim().length >= 12 &&
    !/^(?:todo|tbd|pending|none|n\/a|<|\[)/i.test(text.trim())
  );
}

function validate(entry, index) {
  const invalid = (message) => {
    throw Error(policyPath + " entry " + (index + 1) + ": " + message);
  };
  if (
    !entry ||
    fields.some((key) => !Object.hasOwn(entry, key)) ||
    Object.keys(entry).length !== fields.length
  )
    invalid("Expected only " + fields.join(", ") + ".");
  const { path, lines, category, reason, verification, sha256 } = entry;
  if (!exactPath(path)) invalid("Use one exact repository source path.");
  if (!Number.isSafeInteger(lines) || lines <= LIMIT)
    invalid("Use the exact code-line count above " + LIMIT + ".");
  if (!categories.includes(category))
    invalid("Choose " + categories.join(", ") + ".");
  if (!explanation(reason) || !explanation(verification))
    invalid("Explain why the file stays together and how it was tested.");
  if (typeof sha256 !== "string" || !/^[0-9a-f]{64}$/.test(sha256))
    invalid("Use the source fingerprint printed by pnpm lint:length.");
  return { path, lines, category, reason, verification, sha256 };
}

export function parsePolicy(text) {
  let entries;
  try {
    entries = JSON.parse(text);
  } catch {
    throw Error(policyPath + " must be valid JSON.");
  }
  if (!Array.isArray(entries)) throw Error(policyPath + " must be an array.");
  const policy = new Map();
  for (const [i, value] of entries.entries()) {
    const entry = validate(value, i);
    if (policy.has(entry.path))
      throw Error(policyPath + ": duplicate path " + entry.path);
    policy.set(entry.path, entry);
  }
  return policy;
}

// Git checkouts can change CRLF. Preserve all other source changes.
export function fingerprint(text) {
  return createHash("sha256")
    .update(text.replaceAll("\r\n", "\n"))
    .digest("hex");
}

// A matching request can enter review. Only the separate protected-main
// evidence job can establish that the reviewer actually approved it.
export function checkSize(path, text, request) {
  const lines = reviewLines(path, text);
  if (lines === undefined || lines <= LIMIT) {
    if (request)
      return { error: path + ": remove the unused request from " + policyPath };
    return { lines };
  }
  const sha256 = fingerprint(text);
  if (
    request?.path === path &&
    request.lines === lines &&
    request.sha256 === sha256
  )
    return { lines };
  const problem = request
    ? path + " changed. Renew the request for " + lines + " code lines."
    : violation(path, text, lines);
  return {
    lines,
    error:
      problem + " Any exception needs independent review. sha256=" + sha256,
  };
}
