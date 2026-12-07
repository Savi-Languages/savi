import { api } from "./instances";
import { matchesLanguage } from "./languageTag";
import { reviewCardPrompt } from "./reviewCard";
import { readingStudyApi, segmentReadingText } from "./readingStudy";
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
  // Audio-alignment chunks can begin in the middle of a dictionary word.
  // Segment the original sentence, reusing annotations only at exact spans.
  const text = tokens.map((token) => token.text).join("");
  let at = 0;
  const annotated = new Map(
    tokens.map((token) => {
      const start = at;
      at += token.text.length;
      return [start, token] as const;
    }),
  );
  const copula = /^の(でしょう|でした|です)$/u;
  const lexical = text
    .split(/(の(?:でしょう|でした|です))/u)
    .flatMap((chunk) => {
      const ending = copula.exec(chunk)?.[1];
      // The explanatory の precedes the polite copula. Some Japanese ICU
      // versions tokenize のでしょう as ので + しょう.
      return ending
        ? [
            { text: "の", lemma: "の" },
            { text: ending, lemma: ending },
          ]
        : segmentReadingText(chunk);
    });
  const entries = new Map<string, DictResponse | undefined>();
  async function dictionary(term: string) {
    if (!entries.has(term))
      entries.set(term, await lookup(term).catch(() => undefined));
    return entries.get(term)?.entries[0];
  }
  // Older Android ICU can split the kana ending off a verb, e.g. 言 + う.
  // Join only a form that the dictionary actually recognizes at this range.
  let pos = 0;
  for (let i = 0; i < lexical.length - 1 && pos < end; i++) {
    const word = lexical[i].text;
    const suffix = lexical[i + 1].text;
    const combined = word + suffix;
    if (
      pos + combined.length > start &&
      /\p{Script=Han}$/u.test(word) &&
      /^[ぁ-ん]*[うくぐすつぬぶむるい]$/u.test(suffix) &&
      (await dictionary(combined))
    ) {
      lexical.splice(i, 2, { text: combined, lemma: combined });
    }
    pos += lexical[i].text.length;
  }
  let offset = 0;
  const covered = lexical.flatMap((lexeme) => {
    const at = offset;
    const timed = annotated.get(at);
    const token = timed?.text === lexeme.text ? timed : lexeme;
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
        ? await dictionary(token.lemma ?? token.text)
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
  const language = matchesLanguage(item.lang, "ja") ? "ja" : item.lang;
  if (client !== api || language !== "ja")
    return client.getDict(language, term);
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
