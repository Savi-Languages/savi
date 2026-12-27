import packUrl from "../assets/reading-dictionary/study-terms.bin?url";
import {
  normalizedBuckets,
  ranks,
  studyForm,
  targetBand,
} from "./studyFrequency";
import { segmentReadingText } from "./readingStudy";
import type { SidecarLine, WordsBuckets } from "./types";
import { estimateWord, type WordEvidence } from "./wordKnowledge";
import { relevance } from "./personalPractice";
import { calibrated, type Calibration } from "./calibration";
import { estimateLevel, type Placement } from "./placement";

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
  const tokens = segmentReadingText(dialogue.normalize("NFKC"));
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
      const word = studyForm(match);
      if (word) words.add(word);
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
  profile?: {
    read: (word: string) => WordEvidence | undefined;
    placement?: Placement;
    stats?: Calibration;
    now: number;
    passageLimit?: number;
    startIndex?: number;
    exclude?: ReadonlySet<string>;
  },
) {
  const limit =
    profile?.passageLimit === undefined
      ? undefined
      : Math.min(24, Math.max(1, Math.floor(profile.passageLimit)));
  const states = normalizedBuckets({ buckets });
  const band = targetBand(states);
  const speakers = new Set<string>();
  for (const { text } of lines) {
    const label = text.match(/^[（【(]([^）】)（(]{2,12})/u)?.[1];
    if (label) speakers.add(label.normalize("NFKC").trim());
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
  for (let index = profile?.startIndex ?? 0; index < lines.length; index++) {
    const line = lines[index];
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
        !profile?.exclude?.has(w) &&
        states.get(w) !== "known" &&
        states.get(w) !== "word_box",
    );
    const difficulty = focus.length * 5 + Math.abs(text.length - 22) / 5;
    for (const word of focus) {
      const old = candidates.get(word);
      if (!old) candidates.set(word, { word, index, count: 1, difficulty });
      else {
        old.count++;
        if (!limit && difficulty < old.difficulty) {
          old.index = index;
          old.difficulty = difficulty;
        }
      }
    }
    if (limit && candidates.size >= limit) break;
  }
  // Reward repeated encounters, but cap the weight of a single show's
  // vocabulary. Prefer separate scenes over two words from the same cue.
  const placement = profile?.placement;
  // A placement check steers practice, never changes coverage or known words.
  const target = placement
    ? Math.max(band, Math.floor(estimateLevel(placement.answers).mean))
    : band;
  function score(item: { word: string; count: number }) {
    const rank = ranks.get(item.word);
    const group = rank === undefined ? undefined : Math.floor(rank / 1000);
    const repeat = Math.min(item.count, 4);
    const base =
      group === undefined
        ? repeat * 2 - 12
        : repeat * 3 - Math.abs(group - target);
    if (!profile) return base;
    const evidence = profile.read(item.word);
    const input = {
      word: item.word,
      evidence,
      placement,
      band: group,
      now: profile.now,
    };
    const reading =
      calibrated(estimateWord(input, "reading"), "reading", profile.stats)
        .probability ?? 0.5;
    const listening = estimateWord(input, "listening").probability ?? 0.5;
    return (
      base + relevance(evidence, profile.now) + (1 - reading - listening) * 3
    );
  }
  const ranked = [...candidates.values()]
    .map((item) => ({
      ...item,
      priority: score(item),
    }))
    .sort(
      (a, b) =>
        (limit ? a.index - b.index : 0) ||
        b.priority - a.priority ||
        a.difficulty - b.difficulty ||
        a.index - b.index,
    );
  const used = new Set<number>();
  const first: typeof ranked = [],
    rest: typeof ranked = [];
  for (const item of ranked) {
    (used.has(item.index) ? rest : first).push(item);
    used.add(item.index);
  }
  return limit ? ranked.slice(0, limit) : first.concat(rest).slice(0, 10);
}
