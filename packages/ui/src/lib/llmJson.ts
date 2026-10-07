// Salvaging JSON out of an LLM reply.
//
// `POST /v2/ai/chat` has no schema-constrained output mode — no
// `response_format`, no tool calls — so "reply with JSON" is a request, not a
// guarantee, and every caller has to cope with what actually comes back. This
// is the TypeScript twin of `crates/savi-daemon/src/enrichment.rs`
// (`strip_code_fences`, `extract_json_object`,
// `escape_control_chars_in_strings`), same steps in the same order. Keep the
// two in step: they exist because of failures observed from real providers, not
// hypothetical ones.
//
// Deliberately outside `chat/` — nothing here is about scenes, and the next
// LLM-reading feature should not have to reinvent it.

/** Strip a leading ```json / ``` fence and its trailing ```. */
export function stripCodeFences(text: string): string {
  let t = text.trim();
  if (t.startsWith("```json")) t = t.slice(7);
  else if (t.startsWith("```")) t = t.slice(3);
  if (t.endsWith("```")) t = t.slice(0, -3);
  return t.trim();
}

/** The outermost `{ … }`, ignoring prose either side of it.
 *
 *  Models add a "Here's the scene:" preamble despite being told not to; the
 *  object is still in there. Returns the input unchanged when there is no
 *  balanced-looking pair, so the caller's parse fails on the real text rather
 *  than on a truncation of it. */
export function extractJsonObject(text: string): string {
  const t = stripCodeFences(text);
  const a = t.indexOf("{");
  const b = t.lastIndexOf("}");
  return b > a && a >= 0 ? t.slice(a, b + 1) : t;
}

/** As `extractJsonObject`, for a reply whose top level is an array. */
export function extractJsonArray(text: string): string {
  const t = stripCodeFences(text);
  const a = t.indexOf("[");
  const b = t.lastIndexOf("]");
  return b > a && a >= 0 ? t.slice(a, b + 1) : t;
}

/** Escape raw control characters that appear INSIDE string literals.
 *
 *  `gemini-2.5-flash` emits multi-line string values with a literal newline —
 *  invalid JSON that makes the whole object unparseable, so one stray newline
 *  in a stage direction would otherwise throw away an entire scene brief.
 *  Whitespace BETWEEN tokens is structural and left alone, and an
 *  already-escaped sequence passes through verbatim (so `\"` is not mistaken
 *  for the end of the string). */
export function escapeControlCharsInStrings(s: string): string {
  let out = "";
  let inString = false;
  let escaped = false;
  for (const c of s) {
    if (!inString) {
      if (c === '"') inString = true;
      out += c;
      continue;
    }
    if (escaped) {
      out += c;
      escaped = false;
      continue;
    }
    if (c === "\\") {
      out += c;
      escaped = true;
    } else if (c === '"') {
      out += c;
      inString = false;
    } else if (c === "\n") {
      out += "\\n";
    } else if (c === "\r") {
      out += "\\r";
    } else if (c === "\t") {
      out += "\\t";
    } else if (c.codePointAt(0)! < 0x20) {
      out += `\\u${c.codePointAt(0)!.toString(16).padStart(4, "0")}`;
    } else {
      out += c;
    }
  }
  return out;
}

/** Parse an LLM reply into `T`, or `null` if nothing usable came back.
 *
 *  The validator is MANDATORY and there is no `as T` escape hatch on purpose:
 *  a reply that parses as JSON but carries the wrong fields is the common
 *  failure, and casting it turns that into `undefined` showing up in the UI
 *  three layers away instead of a clean retry here.
 *
 *  `shape` picks which extractor runs first; everything else is identical. */
export function parseLlmJson<T>(
  text: string,
  validate: (value: unknown) => T | null,
  shape: "object" | "array" = "object",
): T | null {
  const extracted =
    shape === "array" ? extractJsonArray(text) : extractJsonObject(text);
  for (const candidate of [extracted, escapeControlCharsInStrings(extracted)]) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(candidate);
    } catch {
      continue;
    }
    return validate(parsed);
  }
  return null;
}

// ── Validator helpers ────────────────────────────────────────────────────────
// Small enough that each caller could write them, common enough that six
// copies would drift.

export function asRecord(v: unknown): Record<string, unknown> | null {
  return typeof v === "object" && v !== null && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null;
}

/** A non-empty trimmed string, or `null`. Blank and whitespace-only are the
 *  same thing — a model that "answered" with three spaces did not answer. */
export function asText(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t === "" ? null : t;
}

export function asArray(v: unknown): unknown[] {
  return Array.isArray(v) ? v : [];
}
