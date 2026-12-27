import { matchesLanguage } from "../lib/languageTag";
import { hiraganaReading } from "../lib/readingFurigana";
import type { RangeWord } from "../lib/readerDictionary";
import ReaderAnswerText from "./ReaderAnswerText";

export interface SelectionResult {
  text: string;
  words: RangeWord[];
}

function boundaryNote(words: RangeWord[]) {
  const first = words[0];
  const last = words[words.length - 1];
  const startsInside = (first?.selectedOffset ?? 0) > 0;
  const endsInside =
    last?.selectedOffset !== undefined &&
    last.selectedOffset + last.selected.length < last.word.length;
  if (startsInside && endsInside) {
    return first === last
      ? "Your selection is inside " + first.word + "."
      : "Your selection starts inside " +
          first.word +
          " and ends inside " +
          last.word +
          ".";
  }
  if (startsInside) return "Your selection starts inside " + first.word + ".";
  if (endsInside) return "Your selection ends inside " + last.word + ".";
  return "";
}

export default function SelectionMeaning({
  text,
  words,
  lang,
}: SelectionResult & { lang: string }) {
  const paragraphs = text
    .trim()
    .split(/\r?\n(?:[ \t]*\r?\n)+/)
    .filter(Boolean);
  const boundary = boundaryNote(words);
  const spoken = words.map(
    (part) =>
      part.reading || (!/\p{Script=Han}/u.test(part.word) ? part.word : ""),
  );
  const phrase = words.map((part) => part.word).join("");
  const kana =
    matchesLanguage(lang, "ja") &&
    !boundary &&
    /\p{Script=Han}/u.test(phrase) &&
    spoken.every(Boolean)
      ? hiraganaReading(spoken.join(""))
      : "";
  const visible = words.filter(
    (part) =>
      part.meaning ||
      part.senses?.length ||
      (part.reading && part.reading !== part.word) ||
      part.selectedOffset !== undefined,
  );
  return (
    <>
      {kana && (
        <p className="reader-phrase-kana" lang="ja" aria-label="Reading">
          {kana}
        </p>
      )}
      {paragraphs.length > 0 && (
        <div className="reader-phrase-meaning">
          {paragraphs.map((paragraph, i) => (
            <p key={i}>
              <ReaderAnswerText text={paragraph} />
            </p>
          ))}
        </div>
      )}
      {boundary && (
        <p className="reading-small reader-range-boundary">{boundary}</p>
      )}
      {visible.length > 0 && (
        <dl
          aria-label="Words in your selection"
          className="reader-phrase-words"
        >
          {visible.map((part, i) => (
            <div key={i}>
              <dt lang={lang}>
                {part.selectedOffset === undefined ? (
                  part.word
                ) : (
                  <>
                    {part.word.slice(0, part.selectedOffset)}
                    <mark>{part.selected}</mark>
                    {part.word.slice(
                      part.selectedOffset + part.selected.length,
                    )}
                  </>
                )}
                {part.reading && part.reading !== part.word && (
                  <small>{part.reading}</small>
                )}
              </dt>
              {(part.meaning || !!part.senses?.length) && (
                <dd>
                  {part.meaning ||
                    (part.senses?.length ? (
                      <details>
                        <summary
                          aria-label={"Dictionary meanings for " + part.word}
                        >
                          Dictionary meanings
                        </summary>
                        <ul>
                          {part.senses.map((sense) => (
                            <li key={sense}>{sense}</li>
                          ))}
                        </ul>
                      </details>
                    ) : null)}
                </dd>
              )}
            </div>
          ))}
        </dl>
      )}
    </>
  );
}
