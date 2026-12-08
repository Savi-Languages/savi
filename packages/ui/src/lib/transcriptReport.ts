import type { Sidecar, WordsReport } from "./types";

// Android can segment the kanji stem of an inflected word on its own
// (e.g. 書 in 書けない). Count a one-kanji Japanese headword only when
// its written neighbors give independent evidence of a word boundary.
function isolatedKanji(line: string, index: number, word: string) {
  const before = line.slice(0, index);
  const after = line.slice(index + word.length);
  const left =
    !/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー]$/u.test(
      before,
    ) || /[はがをとのにでへもや]$/u.test(before);
  const right =
    !/^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー]/u.test(after) ||
    /^(?:[はがをとのにへもや]|から|まで|です|だ[よね]?)/u.test(after);
  return left && right;
}

export function transcriptReport(sidecar: Sidecar, vocabulary?: WordsReport) {
  const lines = sidecar.lines.filter((line) => line.text.trim());
  const spans = lines
    .filter(
      (line) =>
        Number.isFinite(line.startMs) &&
        Number.isFinite(line.endMs) &&
        line.endMs > line.startMs,
    )
    .sort((a, b) => a.startMs - b.startMs);
  let captionedMs = 0;
  let end = 0;
  for (const line of spans) {
    captionedMs += Math.max(0, line.endMs - Math.max(end, line.startMs));
    end = Math.max(end, line.endMs);
  }

  // Only show exact, whole written forms from the learner's word box.
  // Device segmentation cannot establish a vocabulary coverage percentage.
  const tracked = new Set(vocabulary?.wordBox.map((word) => word.lemma));
  const matches = new Map<
    string,
    { term: string; example: string; count: number }
  >();
  if (tracked.size && typeof Intl.Segmenter === "function") {
    let segmenter: Intl.Segmenter;
    try {
      segmenter = new Intl.Segmenter(sidecar.lang, { granularity: "word" });
    } catch {
      return { captionedMs, lines: lines.length, words: [] };
    }
    for (const line of lines) {
      for (const { segment, isWordLike, index } of segmenter.segment(
        line.text,
      )) {
        if (!isWordLike || !tracked.has(segment)) continue;
        if (
          /^ja(?:-|$)/i.test(sidecar.lang) &&
          /^\p{Script=Han}$/u.test(segment) &&
          !isolatedKanji(line.text, index, segment)
        )
          continue;
        const existing = matches.get(segment);
        if (existing) existing.count++;
        else
          matches.set(segment, { term: segment, example: line.text, count: 1 });
      }
    }
  }
  const words = [...matches.values()].sort((a, b) => b.count - a.count);
  return { captionedMs, lines: lines.length, words };
}
