import {
  Fragment,
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  PassageTranslation,
  WordSurface,
  type TranslationState,
} from "../PassageText";
import { ListeningLine, Passage } from "../ReadListenPage";
import { Glyph } from "../../coast/studio/Glyph";
import ReadingWordButton from "../ReadingWordButton";
import Icon from "../Icon";
import { hiraganaReading } from "../../lib/readingFurigana";
import { matchesLanguage } from "../../lib/languageTag";
import { activeReadingIndex, type ReadingSentence } from "../../lib/reading";
import { readingTokens, type ReadingToken } from "../../lib/readingStudy";
import type { SubtitleTranslationLoader } from "../../lib/subtitleTranslation";

const readingStatusLabel: Record<
  NonNullable<ReadingToken["status"]>,
  string
> = {
  known: "known",
  studied: "learning",
  encountered: "seen before",
  new_to_baseline: "new to your recorded history",
  no_evidence: "unassessed",
};
// The browser can wrap text inside a word button. Placing its punctuation
// inside the same button keeps Japanese brackets with the name at large sizes.
function passageWords(tokens: ReadingToken[]) {
  const words: {
    token: ReadingToken;
    index: number;
    offset: number;
    prefix: string;
    suffix: string;
  }[] = [];
  let offset = 0;
  for (const [index, token] of tokens.entries()) {
    const last = words.at(-1);
    if (
      !token.lemma &&
      last?.token.lemma &&
      /^[\p{Pe}\p{Pf}、。，．！？：；…!?,.:;]+$/u.test(token.text)
    ) {
      last.suffix += token.text;
    } else {
      let prefix = "";
      if (token.lemma) {
        while (words.length) {
          const previous = words[words.length - 1].token;
          if (previous.lemma || !/^[\p{Ps}\p{Pi}]+$/u.test(previous.text))
            break;
          prefix = previous.text + prefix;
          words.pop();
        }
      }
      words.push({ token, index, offset, prefix, suffix: "" });
    }
    offset += token.text.length;
  }
  return words;
}
// Only the active passage receives clock updates; a long book must not rebuild
// thousands of word buttons on every audio tick.
export const ReadingPassage = memo(function ReadingPassage({
  listenSize,
  index,
  sentence,
  lang,
  chapter,
  evidence,
  active,
  playing,
  timeMs,
  furigana,
  wordColor,
  translationLoader,
  bookmarked,
  onOpen,
  onSeek,
}: {
  listenSize?: number;
  index: number;
  sentence: ReadingSentence;
  lang: string;
  chapter?: string;
  evidence?: ReadingToken[];
  active: boolean;
  playing: boolean;
  timeMs: number;
  furigana: boolean;
  wordColor: boolean;
  translationLoader?: SubtitleTranslationLoader;
  bookmarked: boolean;
  onOpen: (index: number, token?: ReadingToken) => void;
  onSeek?: (timeMs: number, passage?: number) => void;
}) {
  const tokens = useMemo(
    () => readingTokens(sentence.text, sentence.words, evidence, lang),
    [sentence, evidence, lang],
  );
  const wordIndex = timeMs >= 0 ? activeReadingIndex(tokens, timeMs) : -1;
  const words = useMemo(() => passageWords(tokens), [tokens]);
  const start = sentence.startMs;
  const isJapanese = matchesLanguage(lang, "ja");
  const line = (
    <p lang={lang} data-size={listenSize}>
      {words.map(({ token, index: i, offset, prefix, suffix }) => {
        const rawReading =
          token.reading ??
          sentence.furigana?.find((r) => r.word === token.text)?.reading;
        const reading =
          rawReading && isJapanese ? hiraganaReading(rawReading) : rawReading;
        const text = (
          <WordSurface reading={furigana ? reading : undefined}>
            {token.text}
          </WordSurface>
        );
        return token.lemma ? (
          <ReadingWordButton
            key={i}
            aria-current={wordIndex === i || undefined}
            onHold={
              onSeek && (token.startMs ?? sentence.startMs) !== undefined
                ? () => onSeek(token.startMs ?? sentence.startMs!)
                : undefined
            }
            className={
              `reading-word ` +
              `${wordColor && token.status ? `word-${token.status}` : ""} ` +
              `${wordIndex === i ? "word-speaking" : ""}`
            }
            onClick={() =>
              onOpen(index, {
                ...token,
                textOffset: offset,
              })
            }
            aria-label={
              `${token.text}${reading ? ` (${reading})` : ""}` +
              (wordColor && token.status
                ? `, ${readingStatusLabel[token.status]}`
                : "") +
              ": look up"
            }
          >
            {prefix}
            {text}
            {suffix}
          </ReadingWordButton>
        ) : (
          <span key={i}>{text}</span>
        );
      })}
    </p>
  );
  const translation = translationLoader && !matchesLanguage(lang, "en") && (
    <ReadingPassageTranslation
      loader={translationLoader}
      text={sentence.text}
      source={lang}
    />
  );
  if (listenSize !== undefined)
    return (
      <ListeningLine onStudy={() => onOpen(index)}>
        {line}
        {translation}
      </ListeningLine>
    );
  return (
    <Fragment>
      {chapter && <h2 className="reading-chapter">{chapter}</h2>}
      <Passage
        data-sentence={index}
        active={active}
        playing={playing}
        data-bookmarked={bookmarked || undefined}
        playLabel={`Play passage ${index + 1}`}
        onPlayCue={
          onSeek && start !== undefined ? () => onSeek(start, index) : undefined
        }
      >
        {line}
        {translation}
        <button
          className="reading-study"
          aria-label={`Open passage ${index + 1}`}
          title={bookmarked ? "Study saved passage" : "Study passage"}
          aria-description={bookmarked ? "Saved" : undefined}
          onClick={() => onOpen(index)}
        >
          {bookmarked ? (
            <Glyph name="Bookmark" />
          ) : (
            <Icon name="book" size={17} />
          )}
        </button>
      </Passage>
    </Fragment>
  );
});

function ReadingPassageTranslation({
  loader,
  source,
  text,
}: {
  loader: SubtitleTranslationLoader;
  source: string;
  text: string;
}) {
  const element = useRef<HTMLSpanElement>(null);
  const [state, setState] = useState<TranslationState>({ status: "idle" });
  const load = useCallback(() => {
    setState({ status: "loading" });
    void loader
      .load(source, "en", text)
      .then((translation) => setState({ status: "ready", text: translation }))
      .catch(() => setState({ status: "error" }));
  }, [loader, source, text]);
  useEffect(() => {
    const node = element.current;
    if (!node || state.status !== "idle") return;
    if (typeof IntersectionObserver === "undefined") {
      load();
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          observer.disconnect();
          load();
        }
      },
      {
        root: node.closest(".reading-scroll"),
        rootMargin: "180px 0px",
        threshold: 0.01,
      },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [load, state.status]);
  return <PassageTranslation state={state} retry={load} element={element} />;
}
