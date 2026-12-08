import { displayTitle, showOf } from "./episodeDisplay";
import type { LibraryEpisode } from "./driveLibrary";
import type { SidecarLine } from "./types";
import { api } from "./instances";
import { studyApi } from "./studyApi";
import { watchReviewRequest, type WatchReviewItem } from "./watchReview";
import type { ReadingDocument, ReadingSentence, ReadingWord } from "./reading";
export interface ReadingToken extends ReadingWord {
  /**
   * UTF-16 offset in the unchanged passage; identifies repeated occurrences.
   */
  textOffset?: number;
  /** Original tap retained so the reader can undo a longer-expression match. */
  expressionBase?: ReadingToken;
  exactLookup?: boolean;
  /** The character picker can select an existing token or draw a new range. */
  characterSelection?: "word" | "range";
  lemma?: string;
  status?:
    "known" | "studied" | "encountered" | "new_to_baseline" | "no_evidence";
  reportable?: boolean;
}
export interface ReadingEvidence {
  sentences: { index: number; tokens: ReadingToken[] }[];
  baseline: string;
  ankiObservedAtMs: number | null;
}
export const readingStudyApi = studyApi;
export function readingEvidence(
  id: string,
  offset: number,
  count: number,
): Promise<ReadingEvidence> {
  return api.getJson(
    `/v2/reading/${id}/evidence?offset=${offset}&count=${count}`,
  );
}
/**
 * Imported word timings may cover part of a sentence. Never invent timings for
 * uncovered text.
 */
export function readingTokens(
  text: string,
  words: ReadingWord[] | undefined,
  evidence: ReadingToken[] | undefined,
  lang = "ja",
): ReadingToken[] {
  if (
    evidence?.some((t) => t.lemma) &&
    evidence.map((t) => t.text).join("") === text
  ) {
    let wordCursor = 0;
    const spans = (words ?? []).flatMap((word) => {
      const start = text.indexOf(word.text, wordCursor);
      if (start < 0) return [];
      wordCursor = start + word.text.length;
      return [{ ...word, start, end: wordCursor }];
    });
    let cursor = 0;
    return evidence.flatMap((token) => {
      const start = cursor;
      cursor += token.text.length;
      const matched = spans.filter((w) => w.start >= start && w.end <= cursor);
      if (!token.lemma)
        return readingTokens(token.text, matched, undefined, lang);
      const complete =
        matched.length > 0 &&
        matched.map((w) => w.text).join("") === token.text;
      const first = matched[0],
        last = matched[matched.length - 1];
      return [
        {
          ...token,
          ...(complete
            ? {
                reading:
                  matched.length === 1
                    ? (first.reading ?? token.reading)
                    : token.reading,
                ...(matched.every(
                  (w) => w.startMs !== undefined && w.endMs !== undefined,
                )
                  ? { startMs: first.startMs, endMs: last.endMs }
                  : {}),
              }
            : {}),
        },
      ];
    });
  }
  if (words?.length) {
    const out: ReadingToken[] = [];
    let cursor = 0;
    for (const word of words) {
      const at = text.indexOf(word.text, cursor);
      if (at < 0) continue;
      if (at > cursor)
        out.push(...segmentReadingText(text.slice(cursor, at), lang));
      out.push({ ...word, lemma: word.text });
      cursor = at + word.text.length;
    }
    if (cursor < text.length)
      out.push(...segmentReadingText(text.slice(cursor), lang));
    return out;
  }
  return segmentReadingText(text, lang);
}
// All cues in a transcript normally share a locale. Retain just that segmenter.
let wordSegmenter: { lang: string; value?: Intl.Segmenter } | undefined;

export function segmentReadingText(text: string, lang = "ja"): ReadingToken[] {
  if (wordSegmenter?.lang !== lang) {
    let value: Intl.Segmenter | undefined;
    if (typeof Intl.Segmenter === "function") {
      try {
        value = new Intl.Segmenter(lang, { granularity: "word" });
      } catch (error) {
        // Imported books can name a language instead of using a locale tag.
        if (!(error instanceof RangeError)) throw error;
      }
    }
    wordSegmenter = { lang, value };
  }
  if (wordSegmenter.value) {
    return [...wordSegmenter.value.segment(text)].map(
      ({ segment, isWordLike }) => ({
        text: segment,
        ...(isWordLike ? { lemma: segment } : {}),
      }),
    );
  }
  return (
    text.match(
      /[\p{L}\p{M}\p{N}]+(?:[’'][\p{L}\p{M}]+)*|[^\p{L}\p{M}\p{N}]+/gu,
    ) ?? []
  ).map((part) => ({
    text: part,
    ...(/[\p{L}\p{N}]/u.test(part) ? { lemma: part } : {}),
  }));
}
export function readingReviewItem(
  doc: ReadingDocument,
  index: number,
  token?: ReadingToken,
): WatchReviewItem {
  return passageReviewItem(
    {
      id: `reading-${doc.id}-${index}-${token?.lemma ?? ""}`,
      lang: doc.lang,
      episodeId: `reading:${doc.id}:${index}`,
      show: doc.author || "Reading",
      episodeTitle: doc.title,
      reason: "Saved while reading",
    },
    doc.sentences[index],
    doc.sentences,
    index,
    token,
  );
}

export function passageReviewItem(
  source: Pick<
    WatchReviewItem,
    "id" | "lang" | "episodeId" | "show" | "episodeTitle" | "reason"
  >,
  s: ReadingSentence,
  lines: readonly { text: string }[],
  index: number,
  token?: ReadingToken,
): WatchReviewItem {
  const timed =
    s.startMs !== undefined &&
    s.endMs !== undefined &&
    s.endMs > s.startMs &&
    s.endMs - s.startMs <= 120_000;
  return {
    ...source,
    lineStartMs: timed ? s.startMs! : 0,
    lineEndMs: timed ? s.endMs! : 0,
    textTiming: timed ? "timed" : "untimed",
    lineText: s.text,
    focus: token?.lemma ?? token?.text ?? "",
    meaning: "",
    kind: "bookmark",
    state: "bookmark",
    createdAtMs: Date.now(),
    dueAtMs: 0,
    dismissed: false,
    context: lines
      .slice(Math.max(0, index - 3), index)
      .map((s) => s.text)
      // The cloud contract counts UTF-8 bytes, not JavaScript characters.
      // Omitting one oversized context line is safer than cutting a sentence
      // mid-codepoint and still preserves the surrounding lines that fit.
      .filter((text) => new TextEncoder().encode(text).byteLength <= 4_000),
  };
}
/** Keep original video time when a recording uses condensed audio. */
export function listeningReviewItem(
  episode: LibraryEpisode,
  language: string,
  line: SidecarLine,
  lines: readonly { text: string }[],
  index: number,
  token?: ReadingToken,
): WatchReviewItem {
  return passageReviewItem(
    {
      id: JSON.stringify([
        episode.id,
        line.index,
        token?.lemma ?? token?.text ?? "",
      ]),
      episodeId: episode.id,
      lang: episode.lang ?? language,
      show: showOf(episode) ?? "",
      episodeTitle: displayTitle(episode),
      reason: "Saved while listening",
    },
    {
      text: line.text,
      startMs: line.sourceStartMs,
      endMs: line.sourceStartMs + (line.endMs - line.startMs),
    },
    lines,
    index,
    token,
  );
}

export async function saveReadingTarget(
  item: WatchReviewItem,
  admit: boolean,
): Promise<WatchReviewItem> {
  const saved = await watchReviewRequest<WatchReviewItem>("", "POST", {
    ...item,
    kind: "bookmark",
  });
  if (!admit) return saved;
  return watchReviewRequest<WatchReviewItem>(`/${saved.id}`, "PUT", {
    rating: "admit",
    actionId: crypto.randomUUID(),
  });
}

export async function markReadingKnown(
  item: WatchReviewItem,
): Promise<WatchReviewItem> {
  const saved = await saveReadingTarget(item, false);
  return watchReviewRequest<WatchReviewItem>(`/${saved.id}`, "PUT", {
    rating: "already_known",
    actionId: crypto.randomUUID(),
  });
}