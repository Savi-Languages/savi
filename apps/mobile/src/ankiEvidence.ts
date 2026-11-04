import {
  ankiCandidateTexts,
  buildAnkiSnapshot,
  type EvidenceNote,
} from "../../../packages/ui/src/lib/ankiKnowledgeSnapshot";
import type { AnnotatedResponse } from "../../../packages/ui/src/lib/types";
/**
 * Validate complete analyzer coverage before publishing any collection
 * evidence.
 */
export async function analyzeAnkiEvidence(
  notes: EvidenceNote[],
  observedAtMs: number,
  analyze: (
    lines: { index: number; text: string }[],
  ) => Promise<AnnotatedResponse>,
) {
  const candidates = ankiCandidateTexts(notes),
    reportable = new Set<string>();
  const encoder = new TextEncoder();
  for (let offset = 0; offset < candidates.length;) {
    const batch: { index: number; text: string }[] = [];
    let bytes = 0;
    while (offset < candidates.length && batch.length < 1000) {
      const text = candidates[offset],
        size = encoder.encode(text).length;
      if (bytes + size > 400000) break;
      batch.push({ index: batch.length, text });
      bytes += size;
      offset++;
    }
    const result = await analyze(batch);
    // Coverage must be complete before any of it is published: a line the
    // analyzer silently dropped would make words the user knows look new and
    // flood the review queue. The reason names WHAT failed structurally —
    // never the note text itself, which is the user's own study material.
    const invalid = (reason: string) =>
      Error(
        `Anki text analysis was incomplete (${reason}). Retry before ` +
          `syncing evidence.`,
      );
    if (result.lang !== "ja")
      throw invalid(
        `analyzer answered lang ${String(result.lang)}, expected ja`,
      );
    if (!Array.isArray(result.lines)) throw invalid("no lines in the response");
    if (result.lines.length !== batch.length)
      throw invalid(
        `${result.lines.length} lines returned for ${batch.length} sent`,
      );
    const seen = new Set<number>();
    for (const line of result.lines) {
      const expected = batch[line.index];
      if (!expected)
        throw invalid(`line index ${String(line.index)} is outside the batch`);
      if (seen.has(line.index))
        throw invalid(`line index ${line.index} returned twice`);
      if (!Array.isArray(line.tokens))
        throw invalid(`line ${line.index} carries no tokens`);
      const rebuilt = line.tokens.map((t) => t.text).join("");
      if (rebuilt !== expected.text)
        throw invalid(
          `line ${line.index} rebuilt ${rebuilt.length} chars from ` +
            `${line.tokens.length} tokens, expected ${expected.text.length}` +
            describeFirstDifference(rebuilt, expected.text),
        );
      seen.add(line.index);
      for (const token of line.tokens) {
        // An EMPTY parts array means "the analyzer did not split this token",
        // not "this token is empty" — and [] is truthy, so a truthiness test
        // sent every refresh into the rebuild check against "". The rest of
        // the app already reads this as `parts?.length ? parts : token`
        // (PlayerView's renderLineText); this now matches.
        if (!token.parts?.length) continue;
        const fromParts = token.parts.map((p) => p.text).join("");
        if (fromParts !== token.text)
          throw invalid(
            `line ${line.index}: ${token.parts.length} parts rebuilt ` +
              `${fromParts.length} chars, token has ${token.text.length}` +
              describeFirstDifference(fromParts, token.text),
          );
      }
      if (
        // Same empty-array trap: `?? [t]` only covers an ABSENT parts field,
        // so an undivided token's own lemma went uncounted and its note never
        // became reportable evidence.
        line.tokens.some((t) =>
          (t.parts?.length ? t.parts : [t]).some(
            (p) => typeof p.lemma === "string" && p.lemma.length > 0,
          ),
        )
      )
        reportable.add(expected.text);
    }
  }
  return buildAnkiSnapshot(notes, reportable, observedAtMs);
}

/** Where two texts first diverge, as code points. Normalization mismatches —
 *  NBSP for space, full-width for half-width, a stripped zero-width joiner —
 *  are invisible in a rendered string but obvious as a code point pair. Only
 *  the offset and the two code points are reported, never the surrounding
 *  study text. */
function describeFirstDifference(rebuilt: string, expected: string): string {
  const shared = Math.min(rebuilt.length, expected.length);
  for (let at = 0; at < shared; at++) {
    if (rebuilt[at] === expected[at]) continue;
    const got = rebuilt.codePointAt(at)?.toString(16).toUpperCase() ?? "?";
    const want = expected.codePointAt(at)?.toString(16).toUpperCase() ?? "?";
    return `; first differs at ${at}: U+${got} vs U+${want}`;
  }
  return rebuilt.length === expected.length
    ? ""
    : `; identical for ${shared} chars, then one runs on`;
}
