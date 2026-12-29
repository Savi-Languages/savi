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
