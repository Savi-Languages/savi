import {
  applyKnownVocabulary,
  refreshKnownVocabulary,
} from "./knownVocabulary";
import { displayTitle, showOf } from "./episodeDisplay";
import type { LibraryEpisode } from "./driveLibrary";
import type { SidecarLine } from "./types";
import { api } from "./instances";
import { ApiError } from "./api";
import { studyApi } from "./studyApi";
import type { AnnotatedResponse, Bucket } from "./types";
import { studyProgress } from "./studyProgress";
import type { WatchReviewItem } from "./watchReview";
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
    | "known"
    | "studied"
    | "encountered"
    | "new_to_baseline"
    | "no_evidence"
    | null;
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
type ReadingEvidenceLoader = (
  id: string,
  offset: number,
  count: number,
) => Promise<ReadingEvidence>;
type EpisodeAnalyzer = (
  episodeId: string,
  lang: string,
  lines: { index: number; text: string }[],
) => Promise<AnnotatedResponse>;
interface ReadingEvidenceOptions {
  load?: ReadingEvidenceLoader;
  analyze?: EpisodeAnalyzer;
  /** The user enabled a display aid that requires lexical analysis. */
  enhanceLocalEpisode?: boolean;
}
const statusForBucket = (bucket?: Bucket): ReadingToken["status"] =>
  bucket === "known"
    ? "known"
    : bucket === "word_box"
      ? "studied"
      : bucket === "new"
        ? "new_to_baseline"
        : "no_evidence";
async function analyzeEpisode(
  episodeId: string,
  lang: string,
  lines: { index: number; text: string }[],
): Promise<AnnotatedResponse> {
  const result = await api.postJson<{ annotated: AnnotatedResponse }>(
    "/v2/study/episode",
    { episodeId, lang, lines },
  );
  return result.annotated;
}
export async function readingEvidenceForDocument(
  document: ReadingDocument,
  offset: number,
  count: number,
  loadOrOptions:
    ReadingEvidenceLoader | ReadingEvidenceOptions = readingEvidence,
): Promise<ReadingEvidence> {
  const options =
    typeof loadOrOptions === "function"
      ? { load: loadOrOptions }
      : loadOrOptions;
  const load = options.load ?? readingEvidence;
  try {
    const evidence = await load(document.id, offset, count);
    if (document.lang === "ja") await refreshKnownVocabulary();
    const annotated = applyKnownVocabulary({
      lang: document.lang,
      lines: evidence.sentences.map((s) => ({
        index: s.index,
        tokens: s.tokens,
      })),
    } as AnnotatedResponse);
    return {
      ...evidence,
      sentences: annotated.lines.map((l) => ({
        index: l.index,
        tokens: l.tokens as ReadingToken[],
      })),
    };
  } catch (error) {
    // Captured transcripts intentionally remain local while transcript sync is
    // disabled. A missing cloud record must not disable lookup. Only an enabled
    // display aid may request transient, read-only analysis; the Reading record
    // itself is never uploaded here.
    if (!(document.source && error instanceof ApiError && error.status === 404))
      throw error;
    const sentences = document.sentences.slice(offset, offset + count);
    if (options.enhanceLocalEpisode && document.lang === "ja") {
      const analyzed = await (options.analyze ?? analyzeEpisode)(
        document.source.episodeId,
        document.lang,
        sentences.map((sentence, index) => ({
          index: offset + index,
          text: sentence.text,
        })),
      );
      const annotated = applyKnownVocabulary(analyzed);
      return {
        sentences: annotated.lines.map((line) => ({
          index: line.index,
          tokens: line.tokens.map((token) => {
            // A dictionary lookup may merge function words (まし + た) and invent
            // a lookup lemma. Only analyzer content is vocabulary evidence.
            const reportable =
              token.reportable ??
              (token.parts?.length
                ? token.parts.some((part) => !!part.lemma)
                : !!token.lemma);
            return {
              text: token.text,
              reading: token.reading,
              lemma: token.lemma,
              status: reportable
                ? (token.status ?? statusForBucket(token.bucket))
                : undefined,
              reportable,
            };
          }),
        })),
        baseline: "account_history",
        ankiObservedAtMs: null,
      };
    }
    return {
      sentences: sentences.map((sentence, index) => ({
        index: offset + index,
        tokens: readingTokens(sentence.text, sentence.words, undefined),
      })),
      baseline: "local_transcript",
      ankiObservedAtMs: null,
    };
  }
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
          status: token.reportable === false ? undefined : token.status,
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

export function saveReadingTarget(item: WatchReviewItem, admit: boolean) {
  return studyProgress().write(item, admit ? "admit" : "bookmark");
}

export function markReadingKnown(item: WatchReviewItem) {
  return studyProgress().write(item, "already_known");
}
