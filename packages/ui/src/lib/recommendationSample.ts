import type { ReadingSentence } from "./reading";
import { hasAudioTiming } from "./reading/timing";
import { spokenCaptionText } from "./captionDialogue";
import { segmentReadingText } from "./readingStudy";

export function recommendationWords(line: ReadingSentence, lang: string) {
  const text = spokenCaptionText(line.text, lang);
  // Episode readings often have cue timing and no aligned word array.
  return segmentReadingText(text, lang).flatMap((t) =>
    t.lemma && t.reportable !== false && /\p{L}/u.test(t.lemma)
      ? [t.lemma.normalize("NFKC").toLowerCase()]
      : [],
  );
}

export function sampleLines(lines: ReadingSentence[], lang: string) {
  const words = new Set<string>();
  const span: Array<[number, number]> = [];
  let count = 0;
  for (const line of lines.slice(0, 20)) {
    const tokens = recommendationWords(line, lang);
    for (const word of tokens) words.add(word);
    const { startMs: start, endMs: end } = line;
    if (
      start !== undefined &&
      end !== undefined &&
      hasAudioTiming(line) &&
      tokens.length
    ) {
      span.push([start, end]);
      count += tokens.length;
    }
  }
  let ms = 0,
    until = 0;
  for (const [start, end] of span.sort((a, b) => a[0] - b[0])) {
    ms += Math.max(0, end - Math.max(until, start));
    until = Math.max(until, end);
  }
  return { words, speed: ms ? (count * 60000) / ms : 0 };
}

export function evaluateSample(
  sample: ReturnType<typeof sampleLines>,
  index: ReadonlyMap<string, string> | undefined,
  prefs: { difficulty: string; pace: string; practice: boolean },
) {
  let known = 0,
    learning = 0,
    tracked = 0;
  for (const word of sample.words) {
    const bucket = index?.get(word);
    if (bucket !== "known" && bucket !== "word_box" && bucket !== "new")
      continue;
    tracked++;
    if (bucket === "known") known++;
    if (bucket === "word_box") learning++;
  }
  const pace =
    sample.speed > 0 && Number.isFinite(sample.speed)
      ? sample.speed
      : undefined;
  const ratio = tracked ? known / tracked : undefined;
  const familiarity =
    ratio === undefined
      ? 0
      : prefs.difficulty === "Comfortable"
        ? ratio
        : prefs.difficulty === "Challenging"
          ? 1 - ratio
          : 1 - Math.abs(0.8 - ratio);
  const speed = pace === undefined ? 0 : Math.min(1, pace / 240);
  const wantsPace = prefs.pace !== "Any speed";
  // Explicitly requested measurements come before secondary preferences.
  const score =
    (wantsPace && !pace ? -4 : 0) +
    (tracked ? 1 : 0) +
    familiarity +
    (prefs.practice ? Math.min(1, learning / 5) : 0) +
    (wantsPace ? (prefs.pace === "Faster" ? speed : 1 - speed) : 0);
  return {
    score,
    learning,
    tracked,
    pace,
    familiar: tracked ? (100 * known) / tracked : undefined,
    unassessed: index ? sample.words.size - tracked : undefined,
  };
}
