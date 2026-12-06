import { api } from "./instances";
import { reviewCardPrompt } from "./reviewCard";
import { readingStudyApi } from "./readingStudy";
import type { WatchReviewItem } from "./watchReview";
import type { DictResponse } from "./types";
import type { ReadingToken } from "./readingStudy";
import { hiraganaReading } from "./readingFurigana";

export interface RangeWord {
  word: string;
  selected: string;
  reading?: string;
  meaning?: string;
}

export async function rangeWords(
  tokens: ReadingToken[],
  selected: ReadingToken,
  lookup: (term: string) => Promise<DictResponse | undefined>,
): Promise<RangeWord[]> {
  const start = selected.textOffset;
  if (start === undefined || start < 0) return [];
  const end = start + selected.text.length;
  let offset = 0;
  const covered = tokens.flatMap((token) => {
    const at = offset;
    offset += token.text.length;
    const piece = token.text.slice(Math.max(0, start - at), end - at);
    return at < end && offset > start && piece.trim() && token.lemma
      ? [{ token, piece }]
      : [];
  });
  return Promise.all(
    covered.slice(0, 4).map(async ({ token, piece }) => {
      const kana = /^[\p{Script=Hiragana}\p{Script=Katakana}ー]+$/u.test(
        token.text,
      );
      const entry = !kana
        ? (await lookup(token.lemma ?? token.text).catch(() => undefined))
            ?.entries[0]
        : undefined;
      const reading =
        token.reading ?? entry?.readings[0] ?? (kana ? token.text : "");
      return {
        word: token.text,
        selected: piece,
        reading: reading ? hiraganaReading(reading) : undefined,
        meaning: entry?.senses[0]?.glosses.slice(0, 2).join(", "),
      };
    }),
  );
}

/** The public Japanese dictionary is bundled with cloud word cards. Ask for
 * the dictionary form even if the learner previously enriched this card. */
export async function readerDictionary(
  item: WatchReviewItem,
  term: string,
): Promise<DictResponse> {
  const client = readingStudyApi();
  if (client !== api || item.lang !== "ja")
    return client.getDict(item.lang, term);
  const card = await reviewCardPrompt({ ...item, focus: term }, true);
  const doc = new DOMParser().parseFromString(card.html, "text/html");
  const senses = Array.from(doc.querySelectorAll(".sense")).flatMap((el) => {
    const gloss = el.querySelector(".gloss")?.textContent?.trim();
    const pos = el.querySelector(".pos")?.textContent?.trim();
    return gloss ? [{ glosses: [gloss], pos: pos ? [pos] : [] }] : [];
  });
  const reading = doc.querySelector(".reading")?.textContent?.trim();
  return {
    lang: item.lang,
    term,
    entries: senses.length
      ? [
          {
            kanji: [],
            readings: reading ? [reading] : [],
            senses,
          },
        ]
      : [],
  };
}
