import frequency from "../../../../crates/savi-core/data/frequency-ja.txt?raw";
import packUrl from "../assets/reading-dictionary/study-terms.bin?url";
import { japaneseWord } from "./ankiKnowledgeSnapshot";
import { segmentReadingText } from "./readingStudy";
import type { SidecarLine, WordsBuckets } from "./types";

// Same 15k Japanese lemmas as savi-core. See FREQUENCY-JA-ATTRIBUTION.md.
const ranks = new Map<string, number>();
for (const [index, word] of frequency.trim().split(/\r?\n/).entries()) {
  if (!ranks.has(word)) ranks.set(word, index);
}

// Prefer the first frequency band that still has room to grow. This is a
// ranking hint only. Learners can know uncommon words and miss common ones.
function targetBand({ buckets }: WordsBuckets) {
  const coverage = Array<number>(15).fill(0);
  for (const [word, state] of Object.entries(buckets)) {
    if (state !== "known") continue;
    const rank = ranks.get(word);
    if (rank !== undefined) coverage[Math.floor(rank / 1000)]++;
  }
  const band = coverage.findIndex((count) => count < 650);
  return band === -1 ? coverage.length - 1 : band;
}

// Load only after a request for suggestions. Sorted forms use less memory
// on Android than holding the complete dictionary or another large Map.
let pending: Promise<string[]> | undefined;
export function loadStudyTerms(): Promise<readonly string[]> {
  if (typeof DecompressionStream !== "function") return Promise.resolve([]);
  return (pending ??= (async () => {
    const response = await fetch(packUrl, {
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok || !response.body) throw Error("No study terms");
    const stream = response.body.pipeThrough(new DecompressionStream("gzip"));
    return (await new Response(stream).text()).split("\n");
  })().catch(() => {
    // Offline browsers without the asset still have the ranked core.
    pending = undefined;
    return [];
  }));
}

function listed(words: readonly string[], word: string) {
  let lo = 0;
  let hi = words.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (words[mid] < word) lo = mid + 1;
    else hi = mid;
  }
  return words[lo] === word;
}

function termsIn(dialogue: string, extra: readonly string[]) {
  const tokens = segmentReadingText(dialogue);
  const words = new Set<string>();
  for (let i = 0; i < tokens.length; i++) {
    let form = "";
    let match = "";
    let last = i;
    // Preserve a complete dictionary compound across segmenter boundaries.
    // Never bridge punctuation, a speaker label or a word break.
    for (let j = i; j < Math.min(tokens.length, i + 5); j++) {
      const text = tokens[j].lemma;
      if (!text) break;
      form += text;
      if (form.length > 7) break;
      if (form.length < 2) continue;
      if (ranks.has(form) || listed(extra, form)) {
        match = form;
        last = j;
      }
    }
    if (match) {
      words.add(japaneseWord(match));
      i = last;
    }
  }
  return words;
}

// Conservative surface matches when a recording has no cloud annotations.
// Do not assign mastery or create review events from these estimates.
export function episodeSuggestions(
  lines: SidecarLine[],
  { buckets }: WordsBuckets,
  extra: readonly string[] = [],
) {
  const band = targetBand({ buckets });
  const speakers = new Set<string>();
  for (const { text } of lines) {
    const label = text.match(/^[（【(]([^）】)（(]{2,12})/u)?.[1];
    if (label) speakers.add(label.trim());
  }
  const candidates = new Map<
    string,
    {
      word: string;
      index: number;
      count: number;
      difficulty: number;
    }
  >();
  const seen = new Set<string>();
  for (const [index, line] of lines.entries()) {
    const text = line.text.trim();
    if (
      !text ||
      seen.has(text) ||
      text.length > 180 ||
      !Number.isFinite(line.sourceStartMs) ||
      line.sourceStartMs < 0 ||
      !Number.isFinite(line.startMs) ||
      !Number.isFinite(line.endMs) ||
      line.startMs < 0 ||
      line.endMs <= line.startMs
    )
      continue;
    seen.add(text);
    // Strip inner readings first so a speaker such as （田中(たなか)）
    // disappears completely with the outer label.
    const aside = /[（(【][^（(【）)】]*[）)】]/gu;
    const dialogue = text.replace(aside, " ").replace(aside, " ");
    const focus = [...termsIn(dialogue, extra)].filter(
      (w) =>
        !speakers.has(w) &&
        !/^(日間|時間目|分間|年間|週間|ヶ月|か月|世紀)$/u.test(w) &&
        /[\p{Script=Han}ァ-ヺ]/u.test(w) &&
        buckets[w] !== "known" &&
        buckets[w] !== "word_box",
    );
    const difficulty = focus.length * 5 + Math.abs(text.length - 22) / 5;
    for (const word of focus) {
      const old = candidates.get(word);
      if (!old) candidates.set(word, { word, index, count: 1, difficulty });
      else {
        old.count++;
        if (difficulty < old.difficulty) {
          old.index = index;
          old.difficulty = difficulty;
        }
      }
    }
  }
  // Reward repeated encounters, but cap the weight of a single show's
  // vocabulary. Prefer separate scenes over two words from the same cue.
  function score(item: { word: string; count: number }) {
    const rank = ranks.get(item.word);
    if (rank === undefined) return Math.min(item.count, 4) * 2 - 12;
    const group = Math.floor(rank / 1000);
    return Math.min(item.count, 4) * 3 - Math.abs(group - band);
  }
  const ranked = [...candidates.values()].sort(
    (a, b) =>
      score(b) - score(a) || a.difficulty - b.difficulty || a.index - b.index,
  );
  const used = new Set<number>();
  const first: typeof ranked = [],
    rest: typeof ranked = [];
  for (const item of ranked) {
    (used.has(item.index) ? rest : first).push(item);
    used.add(item.index);
  }
  return first.concat(rest).slice(0, 10);
}
