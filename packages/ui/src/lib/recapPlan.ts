import type { Sidecar, SynthesisReport, WordsReport } from "./types";
import type { RecapSegment } from "./recapSource";
/** Same ordering, first-line selection and timing as the desktop recap. */
export function recapPlan(
  synthesis: SynthesisReport,
  knowledge: WordsReport,
  sidecar: Sidecar,
) {
  const graduates = new Set(
    knowledge.wordBox.filter((w) => w.graduationCandidate).map((w) => w.lemma),
  );
  const pool = [
    ...(synthesis.wordBox.length ? synthesis.wordBox : synthesis.new),
  ]
    .sort(
      (a, b) => Number(graduates.has(b.lemma)) - Number(graduates.has(a.lemma)),
    )
    .slice(0, 8);
  const segments: RecapSegment[] = [],
    words: string[] = [];
  for (const word of pool) {
    const line = sidecar.lines.find((l) => l.index === word.lineIndexes[0]);
    if (!line || line.endMs <= line.startMs) continue;
    if (words.length) segments.push({ silenceMs: 900 });
    const clip = { startMs: line.startMs, endMs: line.endMs };
    segments.push(clip, { silenceMs: 400 }, clip);
    words.push(word.lemma);
  }
  if (!words.length) throw Error("No words with recorded lines to recap yet.");
  return { segments, words };
}
