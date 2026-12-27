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

export function recapCues(
  words: string[],
  report: SynthesisReport | null,
  sidecar: Sidecar | null,
) {
  let start: number | null = 0;
  const rows = report ? [...report.wordBox, ...report.new] : [];
  return words.map((word) => {
    const item = rows.find((row) => row.lemma === word);
    const line = sidecar?.lines.find((l) => l.index === item?.lineIndexes[0]);
    const at: number | null = line && line.endMs > line.startMs ? start : null;
    // Both recap planners play the clip twice with 400 ms between plays
    // and a 900 ms pause before the next word.
    if (line && line.endMs > line.startMs && start !== null)
      start += (line.endMs - line.startMs) * 2 + 1300;
    else start = null;
    return { word, reading: item?.reading, line, at };
  });
}
