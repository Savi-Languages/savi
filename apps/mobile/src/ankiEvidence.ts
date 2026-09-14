import {
  ankiCandidateTexts,
  buildAnkiSnapshot,
  type EvidenceNote,
} from "../../../packages/ui/src/lib/ankiKnowledgeSnapshot";
import type { AnnotatedResponse } from "../../../packages/ui/src/lib/types";
/** Validate complete analyzer coverage before publishing any collection evidence. */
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
  for (let offset = 0; offset < candidates.length; ) {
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
    const invalid = () =>
      Error(
        "Anki text analysis was incomplete. Retry before syncing evidence.",
      );
    if (
      result.lang !== "ja" ||
      !Array.isArray(result.lines) ||
      result.lines.length !== batch.length
    )
      throw invalid();
    const seen = new Set<number>();
    for (const line of result.lines) {
      const expected = batch[line.index];
      if (
        !expected ||
        seen.has(line.index) ||
        !Array.isArray(line.tokens) ||
        line.tokens.map((t) => t.text).join("") !== expected.text
      )
        throw invalid();
      seen.add(line.index);
      for (const token of line.tokens) {
        if (
          token.parts &&
          token.parts.map((p) => p.text).join("") !== token.text
        )
          throw invalid();
      }
      if (
        line.tokens.some((t) =>
          (t.parts ?? [t]).some(
            (p) => typeof p.lemma === "string" && p.lemma.length > 0,
          ),
        )
      )
        reportable.add(expected.text);
    }
  }
  return buildAnkiSnapshot(notes, reportable, observedAtMs);
}
