import { readingSubtitleText } from "./readingSubtitleText";

/**
 * Original reading format. Times are milliseconds; absent times stay absent.
 */
export interface ReadingWord {
  text: string;
  reading?: string;
  startMs?: number;
  endMs?: number;
}
export interface ReadingSourceCue {
  index: number;
  startMs: number;
  endMs: number;
}
export interface EpisodeReadingSource {
  kind: "episode";
  episodeKey: string;
  episodeId: string;
  captureId: string | null;
  showKey: string;
  showTitle: string;
  transcriptHash: string;
  sidecarHash: string;
  audioMd5: string | null;
  adapterVersion: number;
  transcriptScope: "raw-track" | "captured-only";
  audioCoverage: "complete" | "partial" | "none";
}
export interface ReadingSentence {
  sourceCue?: ReadingSourceCue;
  text: string;
  startMs?: number;
  endMs?: number;
  words?: ReadingWord[];
  furigana?: { word: string; reading: string }[];
}
export interface ReadingDocument {
  origin?: "device-capture";
  source?: EpisodeReadingSource;
  id: string;
  title: string;
  author: string;
  lang: string;
  sentences: ReadingSentence[];
  chapters?: { title: string; sentence: number }[];
}
export interface ReadingProgress {
  startedAtMs?: number;
  lastReadAtMs?: number;
  sentence: number;
  audioMs: number;
  finished: boolean;
  archived: boolean;
  bookmarks: number[];
  audioFileId: string | null;
}
export interface ReadingRecord {
  document: ReadingDocument;
  progress: ReadingProgress;
  version: number;
  updatedAtMs: number;
}
export interface ReadingSummary {
  origin?: "device-capture";
  source?: EpisodeReadingSource;
  preview?: string;
  id: string;
  title: string;
  author: string;
  lang: string;
  sentenceCount: number;
  durationMs: number | null;
  progress: ReadingProgress;
  version: number;
  updatedAtMs: number;
}
export const emptyReadingProgress = (): ReadingProgress => ({
  sentence: 0,
  audioMs: 0,
  finished: false,
  archived: false,
  bookmarks: [],
  audioFileId: null,
});
export function checkReadingBookmarkCount(previous: number, next: number) {
  if (next > 5000 && next > previous)
    throw Error(
      "A book can have up to 5,000 bookmarks. Remove one to add another.",
    );
}
export const MAX_READING_CHARACTERS = 2_000_000;
const utf8Length = (value: string) => new TextEncoder().encode(value).length;
const MAX_TIME = 604800000;
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw Error("Expected a reading document object.");
  return value as Record<string, unknown>;
}
function timePair(s: { startMs?: number; endMs?: number }) {
  return (
    (s.startMs === undefined && s.endMs === undefined) ||
    (Number.isSafeInteger(s.startMs) &&
      Number.isSafeInteger(s.endMs) &&
      s.startMs! >= 0 &&
      s.endMs! > s.startMs! &&
      s.endMs! <= MAX_TIME)
  );
}
export function validateReadingDocument(value: unknown): ReadingDocument {
  const d = object(value) as unknown as ReadingDocument;
  if (
    typeof d.id !== "string" ||
    !d.id.match(/^[0-9a-f]{8}-[0-9a-f-]{27}$/i) ||
    typeof d.title !== "string" ||
    !d.title.trim() ||
    utf8Length(d.title) > 512 ||
    typeof d.author !== "string" ||
    utf8Length(d.author) > 512 ||
    typeof d.lang !== "string" ||
    !d.lang.match(/^[a-z0-9-]{1,20}$/i)
  )
    throw Error("Invalid title, author or language.");
  if (
    !Array.isArray(d.sentences) ||
    !d.sentences.length ||
    d.sentences.length > 50000
  )
    throw Error("A reading needs 1–50,000 sentences.");
  if (
    d.chapters !== undefined &&
    (!Array.isArray(d.chapters) ||
      d.chapters.length > 1000 ||
      d.chapters.some(
        (c, i) =>
          !c ||
          typeof c.title !== "string" ||
          !c.title.trim() ||
          new TextEncoder().encode(c.title).length > 512 ||
          !Number.isInteger(c.sentence) ||
          c.sentence < 0 ||
          c.sentence >= d.sentences.length ||
          (i > 0 && c.sentence <= d.chapters![i - 1].sentence),
      ))
  )
    throw Error("Invalid chapter boundaries.");
  let total = 0,
    last = -1;
  for (const s of d.sentences) {
    if (
      !s ||
      typeof s.text !== "string" ||
      !s.text.trim() ||
      new TextEncoder().encode(s.text).length > 16000 ||
      !timePair(s)
    )
      throw Error("Invalid sentence or timestamps.");
    if (
      s.sourceCue !== undefined &&
      (!s.sourceCue ||
        !Number.isSafeInteger(s.sourceCue.index) ||
        s.sourceCue.index < 0 ||
        s.sourceCue.startMs === undefined ||
        !timePair(s.sourceCue))
    )
      throw Error("Invalid source cue.");
    total += Array.from(s.text).length;
    if (s.startMs !== undefined) {
      if (s.startMs < last) throw Error("Sentence times must be ordered.");
      last = s.startMs;
    }
    if (s.words !== undefined && !Array.isArray(s.words))
      throw Error("Invalid word annotations.");
    if ((s.words?.length ?? 0) > 4000)
      throw Error("Too many word annotations.");
    let cursor = 0,
      wordStart = -1;
    for (const w of s.words ?? []) {
      if (
        !w ||
        typeof w.text !== "string" ||
        !w.text ||
        utf8Length(w.text) > 1024 ||
        !timePair(w) ||
        (w.reading !== undefined &&
          (typeof w.reading !== "string" || utf8Length(w.reading) > 1024))
      )
        throw Error("Invalid word annotation.");
      const at = s.text.indexOf(w.text, cursor);
      if (at < 0)
        throw Error("Word annotations must match the sentence in order.");
      cursor = at + w.text.length;
      if (w.startMs !== undefined) {
        if (
          s.startMs === undefined ||
          s.endMs === undefined ||
          w.startMs < wordStart ||
          w.startMs < s.startMs ||
          w.endMs! > s.endMs
        )
          throw Error("Word timing must be within its sentence.");
        wordStart = w.startMs;
      }
    }
    if (
      s.furigana !== undefined &&
      (!Array.isArray(s.furigana) ||
        s.furigana.length > 4000 ||
        s.furigana.some(
          (r) =>
            !r ||
            typeof r.word !== "string" ||
            !r.word ||
            utf8Length(r.word) > 1024 ||
            typeof r.reading !== "string" ||
            !r.reading ||
            utf8Length(r.reading) > 1024 ||
            !s.text.includes(r.word),
        ))
    )
      throw Error("Invalid furigana annotations.");
  }
  if (total > MAX_READING_CHARACTERS)
    throw Error("Reading exceeds two million characters.");
  if (d.origin !== undefined && d.origin !== "device-capture")
    throw Error("Invalid reading origin.");
  if (d.source) validateEpisodeSource(d.source);
  return d;
}
function pair(s: Record<string, unknown>): {
  startMs?: number;
  endMs?: number;
} {
  const convert = (ms: unknown, seconds: unknown) => {
    const value = ms ?? seconds;
    if (
      ms === null ||
      seconds === null ||
      (value !== undefined &&
        (typeof value !== "number" || !Number.isFinite(value)))
    )
      throw Error("Timestamps must be numbers.");
    return ms !== undefined
      ? (ms as number)
      : seconds !== undefined
        ? Math.round((seconds as number) * 1000)
        : undefined;
  };
  return {
    startMs: convert(s.startMs, s.start),
    endMs: convert(s.endMs, s.end),
  };
}
function stamp(value: string): number {
  const parts = value.replace(",", ".").split(":").map(Number);
  return Math.round(parts.reduce((n, part) => n * 60 + part, 0) * 1000);
}
function readSourceCue(cue: Record<string, unknown>): ReadingSourceCue {
  return {
    index: cue.index as number,
    startMs: cue.startMs as number,
    endMs: cue.endMs as number,
  };
}

// Text exports can cross accounts. Preserve alignment, excluding the
// original account's capture, book, and audio identifiers.
export function portableReadingJson(doc: ReadingDocument): string {
  const { title, author, lang, chapters, sentences } = doc;
  const origin = doc.source ? "device-capture" : doc.origin;
  return JSON.stringify({ title, author, lang, chapters, sentences, origin });
}

export function parseReadingImport(
  filename: string,
  raw: string,
  lang: string,
): ReadingDocument {
  if (raw.length > 16 * 1024 * 1024) throw Error("Reading file exceeds 16 MB.");
  let title = filename.replace(/\.[^.]+$/, ""),
    author = "",
    sentences: ReadingSentence[],
    chapters: ReadingDocument["chapters"],
    origin: ReadingDocument["origin"];
  const text = raw.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  if (/\.json$/i.test(filename)) {
    const source = object(JSON.parse(text));
    // Older exports included capture identifiers. Keep their upload
    // restriction without inheriting another device's audio identity.
    if (source.origin === "device-capture" || source.source != null)
      origin = "device-capture";
    else if (source.origin != null) throw Error("Invalid reading origin.");
    chapters = source.chapters as ReadingDocument["chapters"];
    if (typeof source.title === "string" && source.title.trim())
      title = source.title;
    if (typeof source.author === "string") author = source.author;
    if (typeof source.lang === "string") lang = source.lang;
    if (!Array.isArray(source.sentences))
      throw Error("Alignment JSON needs a sentences array.");
    sentences = source.sentences.map((v) => {
      const s = object(v);
      if (s.words !== undefined && !Array.isArray(s.words))
        throw Error("Invalid word annotations.");
      return {
        text: s.text as string,
        ...(s.sourceCue === undefined
          ? {}
          : {
              sourceCue: readSourceCue(object(s.sourceCue)),
            }),
        ...pair(s),
        ...(s.words === undefined
          ? {}
          : {
              words: (Array.isArray(s.words) ? s.words : []).map((v) => {
                const w = object(v);
                return {
                  text: (w.text ?? w.word) as string,
                  ...pair(w),
                  ...(typeof w.reading === "string"
                    ? { reading: w.reading }
                    : {}),
                };
              }),
            }),
        ...(s.furigana === undefined
          ? {}
          : { furigana: s.furigana as ReadingSentence["furigana"] }),
      };
    });
  } else if (/\.(srt|vtt)$/i.test(filename)) {
    sentences = [];
    for (const block of text.split(/\n\s*\n/)) {
      const lines = block.split("\n");
      if (
        /\.vtt$/i.test(filename) &&
        /^(NOTE|STYLE|REGION)(\s|$)/.test(lines[0])
      )
        continue;
      const i = lines.findIndex((l) => l.includes("-->"));
      if (i < 0) continue;
      const match = lines[i].match(
        new RegExp(
          /((?:\d+:)?\d{2}:\d{2}[.,]\d{3})\s+-->\s+/.source +
            /((?:\d+:)?\d{2}:\d{2}[.,]\d{3})/.source,
        ),
      );
      if (!match) throw Error("Invalid subtitle timestamp.");
      const cue = readingSubtitleText(lines.slice(i + 1).join("\n"));
      if (cue.text)
        sentences.push({
          ...cue,
          startMs: stamp(match[1]),
          endMs: stamp(match[2]),
        });
    }
  } else if (/\.(txt|md)$/i.test(filename)) {
    if (text.length > MAX_READING_CHARACTERS)
      throw Error("Reading exceeds two million characters.");
    const segmenter =
      typeof Intl.Segmenter === "function"
        ? new Intl.Segmenter(lang, { granularity: "sentence" })
        : undefined;
    // Preserve paragraph, heading and list boundaries. A single newline in
    // wrapped prose does not necessarily close a sentence.
    const blocks = text
      .replace(/^([ \t]*#{1,6} .+)$/gmu, "$1\n")
      .split(/\n\s*\n|\n(?=[ \t]*(?:#{1,6} |[-*+] |\d+[.)] ))/u);
    sentences = blocks.flatMap((block) => {
      const prose = block
        .trim()
        .replace(
          /[^\S\n]*\n[^\S\n]*/gu,
          (breakText, offset: number, source: string) => {
            const after = offset + breakText.length;
            const next = source.slice(after, after + 2);
            const prev = source.slice(Math.max(0, offset - 2), offset);
            const cjk =
              /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}。、「」！？]/u;
            return /^(ja|zh)(-|$)/i.test(lang) &&
              (cjk.test([...next.slice(0, 2)][0] ?? "") ||
                cjk.test(prev.slice(-1)))
              ? ""
              : " ";
          },
        );
      const pieces = segmenter
        ? Array.from(segmenter.segment(prose), (part) => part.segment)
        : prose.split(/(?<=[。！？])|(?<=[.!?])\s+/u);
      return pieces.flatMap((piece) => {
        let rest = piece.trim();
        const result: ReadingSentence[] = [];
        // Long unpunctuated text still needs to fit a valid stored passage.
        while (rest.length > 3000) {
          let cut = rest.lastIndexOf(" ", 3000);
          if (cut < 1500)
            cut = /[\uD800-\uDBFF]/u.test(rest[2999]) ? 2999 : 3000;
          result.push({ text: rest.slice(0, cut) });
          rest = rest.slice(cut).trimStart();
        }
        if (rest) result.push({ text: rest });
        return result;
      });
    });
  } else throw Error("Choose TXT, Markdown, SRT, VTT or aligned JSON.");
  return validateReadingDocument({
    id: crypto.randomUUID(),
    ...(origin ? { origin } : {}),
    title,
    author,
    lang,
    sentences,
    ...(chapters?.length
      ? { chapters }
      : chapters !== undefined
        ? { chapters }
        : {}),
  });
}
// Cache subtree end times so a shorter overlapping cue cannot hide an
// earlier cue, and a lookup can skip expired subtrees.
const timeIndexes = new WeakMap<
  readonly { startMs?: number; endMs?: number }[],
  { indices: number[]; maxEnds: Float64Array; leaves: number }
>();
export function activeReadingIndex(
  spans: readonly { startMs?: number; endMs?: number }[],
  time: number,
): number {
  if (!Number.isFinite(time)) return -1;
  let index = timeIndexes.get(spans);
  if (!index) {
    const indices = spans.flatMap((s, i) =>
      s.startMs === undefined ? [] : [i],
    );
    const leaves = 2 ** Math.ceil(Math.log2(Math.max(1, indices.length)));
    const maxEnds = new Float64Array(leaves * 2).fill(-Infinity);
    indices.forEach((i, leaf) => {
      maxEnds[leaves + leaf] = spans[i].endMs!;
    });
    for (let i = leaves - 1; i > 0; i--)
      maxEnds[i] = Math.max(maxEnds[i * 2], maxEnds[i * 2 + 1]);
    index = { indices, maxEnds, leaves };
    timeIndexes.set(spans, index);
  }
  const { indices, maxEnds, leaves } = index;
  function find(node: number, first: number, size: number): number {
    if (
      first >= indices.length ||
      maxEnds[node] <= time ||
      spans[indices[first]].startMs! > time
    )
      return -1;
    if (size === 1) return indices[first];
    const half = size / 2;
    const later = find(node * 2 + 1, first + half, half);
    return later === -1 ? find(node * 2, first, half) : later;
  }
  return find(1, 0, leaves);
}

export function mostRecentReadingIndex(
  spans: readonly { startMs?: number; endMs?: number }[],
  time: number,
): number {
  if (!Number.isFinite(time)) return -1;
  if (!timeIndexes.has(spans)) activeReadingIndex(spans, time);
  const { indices } = timeIndexes.get(spans)!;
  let lo = 0;
  let hi = indices.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (spans[indices[mid]].startMs! <= time) lo = mid + 1;
    else hi = mid;
  }
  return indices[lo - 1] ?? -1;
}

export function readingSummary(r: ReadingRecord): ReadingSummary {
  const { sentences, chapters: _chapters, ...meta } = r.document;
  return {
    ...meta,
    preview: Array.from(sentences[r.progress.sentence]?.text ?? "")
      .slice(0, 240)
      .join(""),
    sentenceCount: sentences.length,
    durationMs: sentences.reduce<number | null>(
      (n, s) => (s.endMs === undefined ? n : Math.max(n ?? 0, s.endMs)),
      null,
    ),
    progress: r.progress,
    version: r.version,
    updatedAtMs: r.updatedAtMs,
  };
}

export function validateEpisodeSource(s: EpisodeReadingSource): void {
  if (
    s.kind !== "episode" ||
    s.adapterVersion !== 1 ||
    !["raw-track", "captured-only"].includes(s.transcriptScope) ||
    !["complete", "partial", "none"].includes(s.audioCoverage) ||
    ![s.episodeKey, s.episodeId, s.showKey, s.showTitle].every(
      (v) =>
        typeof v === "string" &&
        v.length > 0 &&
        new TextEncoder().encode(v).length <= 2048,
    ) ||
    ![s.transcriptHash, s.sidecarHash].every(
      (v) => typeof v === "string" && /^[a-f0-9]{64}$/.test(v),
    ) ||
    !(
      s.captureId === null ||
      (typeof s.captureId === "string" && s.captureId.length <= 512)
    ) ||
    !(s.audioMd5 === null || /^[a-f0-9]{32}$/.test(s.audioMd5))
  )
    throw Error("Invalid episode reading source.");
}

export function readingPercent({
  progress,
  sentenceCount,
  durationMs,
}: ReadingSummary) {
  if (progress.finished) return 100;
  const ratio = Math.max(
    progress.sentence / Math.max(1, sentenceCount),
    durationMs ? progress.audioMs / durationMs : 0,
  );
  return ratio > 0 ? Math.min(99, Math.max(1, Math.round(100 * ratio))) : 0;
}
