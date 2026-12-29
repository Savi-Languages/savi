import { api } from "./instances";
import { matchesLanguage } from "./languageTag";
import { MissingCloudCardRoute, reviewCardPrompt } from "./reviewCard";
import { readingStudyApi, segmentReadingText } from "./readingStudy";
import type { WatchReviewItem } from "./watchReview";
import type { DictResponse } from "./types";
import type { ReadingToken } from "./readingStudy";
import { hiraganaReading } from "./readingFurigana";
import { uniqueReading } from "./readerPronunciation";

export interface RangeWord {
  word: string;
  selected: string;
  reading?: string;
  meaning?: string;
  senses?: string[];
  uncertainBoundary?: boolean;
  selectedOffset?: number;
}

type PrefixLookup = (text: string) => Promise<DictResponse | null>;

async function compoundParts(text: string, longest: PrefixLookup) {
  let rest = text;
  const parts: DictResponse[] = [];
  while (rest && parts.length < 8) {
    const match = await longest(rest).catch(() => null);
    if (!match?.term || !match.entries.length || !rest.startsWith(match.term))
      return [];
    parts.push(match);
    rest = rest.slice(match.term.length);
  }
  return rest ? [] : parts;
}

export async function rangeWords(
  tokens: ReadingToken[],
  selected: ReadingToken,
  lookup: (term: string) => Promise<DictResponse | undefined>,
  lang = "ja",
  longest?: PrefixLookup,
): Promise<RangeWord[]> {
  const japanese = matchesLanguage(lang, "ja");
  const start = selected.textOffset;
  if (start === undefined || start < 0) return [];
  const end = start + selected.text.length;
  // Audio-alignment chunks can begin in the middle of a dictionary word.
  // Segment the original sentence, reusing annotations only at exact spans.
  const text = tokens.map((token) => token.text).join("");
  if (text.slice(start, end) !== selected.text) return [];
  let at = 0;
  const annotated = new Map(
    tokens.map((token) => {
      const start = at;
      at += token.text.length;
      return [start, token] as const;
    }),
  );
  const verifiedCompounds = new Set<string>();
  const copula = /^の(でしょう|でした|です)$/u;
  const lexical = japanese
    ? text.split(/(の(?:でしょう|でした|です))/u).flatMap((chunk) => {
        const ending = copula.exec(chunk)?.[1];
        // The explanatory の precedes the polite copula. Some Japanese ICU
        // versions tokenize のでしょう as ので + しょう.
        if (ending) verifiedCompounds.add(ending);
        return ending
          ? [
              { text: "の", lemma: "の" },
              { text: ending, lemma: ending },
            ]
          : segmentReadingText(chunk, lang);
      })
    : segmentReadingText(text, lang);
  const entries = new Map<string, DictResponse | undefined>();
  async function dictionary(term: string) {
    if (!entries.has(term))
      entries.set(term, await lookup(term).catch(() => undefined));
    return entries.get(term)?.entries[0];
  }
  // Older Android ICU can split the kana ending off a verb, e.g. 言 + う.
  // Join only a form that the dictionary actually recognizes at this range.
  let pos = 0;
  for (let i = 0; japanese && i < lexical.length - 1 && pos < end; i++) {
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
  if (japanese && longest) {
    // Some Android segmenters return a string of adjacent nouns as one word.
    // Accept smaller boundaries only when the dictionary covers the entire run.
    let offset = 0;
    for (let i = 0; i < lexical.length && offset < end; i++) {
      const word = lexical[i].text;
      offset += word.length;
      if (offset <= start || !/^\p{Script=Han}{3,32}$/u.test(word)) continue;
      const parts = await compoundParts(word, longest);
      for (const part of parts) {
        entries.set(part.term, part);
        verifiedCompounds.add(part.term);
      }
      if (parts.length > 1) {
        lexical.splice(
          i,
          1,
          ...parts.map(({ term }) => ({ text: term, lemma: term })),
        );
        i += parts.length - 1;
      }
    }
  }
  let offset = 0;
  const covered = lexical.flatMap((lexeme) => {
    const at = offset;
    const timed = annotated.get(at);
    const token = timed?.text === lexeme.text ? timed : lexeme;
    offset += token.text.length;
    const piece = token.text.slice(Math.max(0, start - at), end - at);
    return at < end && offset > start && piece.trim() && token.lemma
      ? [{ token, piece, from: Math.max(0, start - at) }]
      : [];
  });
  return Promise.all(
    covered.map(async ({ token, piece, from }, i) => {
      const kana = /^[\p{Script=Hiragana}\p{Script=Katakana}ー]+$/u.test(
        token.text,
      );
      let uncertainBoundary = false;
      let surface = token.text;
      let entry;
      let candidates: DictResponse | undefined;
      if (japanese && piece !== surface && !verifiedCompounds.has(surface)) {
        if (kana) {
          // Android can put several kana words into one run (e.g. ないですが).
          // A greedy prefix can cross the real boundary (ないで + すが).
          // Check the complete spellings at the learner's actual endpoints.
          const exact = async (term: string) => {
            const hit = await longest?.(term).catch(() => null);
            return hit?.term === term && hit.entries.length ? hit : undefined;
          };
          const entire = await exact(surface);
          if (!entire) {
            const pieces = [
              surface.slice(0, from),
              piece,
              surface.slice(from + piece.length),
            ].filter(Boolean);
            const hits = await Promise.all(pieces.map(exact));
            if (hits.every(Boolean)) {
              candidates = hits[pieces.indexOf(piece)];
              entry = candidates?.entries[0];
            } else uncertainBoundary = true;
            surface = piece;
          }
        } else if (/^\p{Script=Han}{3,}$/u.test(surface)) {
          uncertainBoundary = true;
          surface = piece;
        }
      }
      // Bound remote lookups, but never splice the middle out of a reading.
      if (japanese && !kana && (i < 3 || i === covered.length - 1)) {
        const term =
          surface === token.text ? (token.lemma ?? surface) : surface;
        entry = await dictionary(term);
        candidates = entries.get(term);
      }
      const reading =
        (surface === token.text && token.reading) ||
        ((surface !== token.text || token.lemma === surface) &&
          candidates &&
          (!candidates.term || candidates.term === surface) &&
          (!candidates.lang || matchesLanguage(candidates.lang, "ja")) &&
          uniqueReading(surface, candidates.entries)) ||
        (kana ? surface : "");
      const senses = [
        ...new Set(
          entry?.senses
            .map((s) =>
              s.glosses.filter(Boolean).slice(0, 2).join(", ").slice(0, 120),
            )
            .filter(Boolean),
        ),
      ].slice(0, 6);
      return {
        word: surface,
        ...(uncertainBoundary ? { uncertainBoundary: true } : {}),
        selected: piece,
        ...(surface !== piece ? { selectedOffset: from } : {}),
        reading: reading
          ? japanese
            ? hiraganaReading(reading)
            : reading
          : undefined,
        meaning: senses.length === 1 ? senses[0] : undefined,
        ...(senses.length > 1 ? { senses } : {}),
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
  const { token, baseUrl } = client;
  let card;
  try {
    card = await reviewCardPrompt({ ...item, focus: term }, true);
  } catch (error) {
    if (
      error instanceof MissingCloudCardRoute &&
      client.token === token &&
      client.baseUrl === baseUrl
    )
      return client.getDict(language, term);
    throw error;
  }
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
