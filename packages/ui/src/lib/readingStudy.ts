import { api } from "./instances";
import { studyApi } from "./studyApi";
import { watchReviewRequest, type WatchReviewItem } from "./watchReview";
import type { ReadingDocument, ReadingWord } from "./reading";
export interface ReadingToken extends ReadingWord {
  lemma?: string;
  status?:
    | "known"
    | "studied"
    | "encountered"
    | "new_to_baseline"
    | "no_evidence";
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
/** Imported word timings may cover part of a sentence. Never invent timings for uncovered text. */
export function readingTokens(
  text: string,
  words: ReadingWord[] | undefined,
  evidence: ReadingToken[] | undefined,
): ReadingToken[] {
  if (evidence?.map((t) => t.text).join("") === text) {
    let cursor = 0;
    return evidence.map((token) => {
      const at = cursor;
      cursor += token.text.length;
      let wordCursor = 0;
      const w = words?.find((w) => {
        const i = text.indexOf(w.text, wordCursor);
        wordCursor = i + w.text.length;
        return i === at && w.text === token.text;
      });
      return {
        ...token,
        ...(w
          ? {
              reading: w.reading ?? token.reading,
              startMs: w.startMs,
              endMs: w.endMs,
            }
          : {}),
      };
    });
  }
  if (words?.length) {
    const out: ReadingToken[] = [];
    let cursor = 0;
    for (const word of words) {
      const at = text.indexOf(word.text, cursor);
      if (at < 0) continue;
      if (at > cursor) out.push({ text: text.slice(cursor, at) });
      out.push({ ...word, lemma: word.text });
      cursor = at + word.text.length;
    }
    if (cursor < text.length) out.push({ text: text.slice(cursor) });
    return out;
  }
  // Word boundaries are only a lookup fallback, never knowledge or alignment evidence.
  const Segmenter = (
    Intl as unknown as {
      Segmenter?: new (
        lang: string,
        opts: { granularity: string },
      ) => {
        segment(
          text: string,
        ): Iterable<{ segment: string; isWordLike: boolean }>;
      };
    }
  ).Segmenter;
  return Segmenter
    ? [...new Segmenter("ja", { granularity: "word" }).segment(text)].map(
        (s) => ({
          text: s.segment,
          ...(s.isWordLike ? { lemma: s.segment } : {}),
        }),
      )
    : [{ text }];
}
export function readingReviewItem(
  doc: ReadingDocument,
  index: number,
  token?: ReadingToken,
): WatchReviewItem {
  const s = doc.sentences[index];
  return {
    id: `reading-${doc.id}-${index}-${token?.lemma ?? ""}`,
    lang: doc.lang,
    episodeId: `reading:${doc.id}:${index}`,
    show: doc.author || "Reading",
    episodeTitle: doc.title,
    lineStartMs: s.startMs ?? index,
    lineEndMs: s.endMs ?? index + 1,
    lineText: s.text,
    focus: token?.lemma ?? token?.text ?? "",
    meaning: "",
    reason: "Saved while reading",
    kind: "bookmark",
    state: "bookmark",
    createdAtMs: Date.now(),
    dueAtMs: 0,
    dismissed: false,
    context: doc.sentences
      .slice(Math.max(0, index - 3), index)
      .map((s) => s.text),
  };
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
