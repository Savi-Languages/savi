import { WordAnkiExport } from "./WordAnkiExport";
import { useWordDictionary } from "./useWordDictionary";
import ReadingOfflineDictionary from "../ReadingOfflineDictionary";
import LoadingLabel from "../LoadingLabel";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import {
  rangeWords,
  readerDictionary,
  type RangeWord,
} from "../../lib/readerDictionary";
import {
  explainSelection,
  sentenceTranslation,
} from "../../lib/readerAssistant";
import ReaderQuestions from "../ReaderQuestions";
import SelectionMeaning from "../SelectionMeaning";
import { offlineReadingDictionary } from "../../lib/offlineReadingDictionary";
import DictionaryCopyButton from "../DictionaryCopyButton";
import DictionaryHeadword from "../DictionaryHeadword";
import DictionaryMeanings from "../DictionaryMeanings";
import { readingNote, verifiedReading } from "../../lib/readerPronunciation";
import OfflineKanjiDetails from "../OfflineKanjiDetails";
import { readingAccountScope } from "../../lib/readingRepository";
import type { ReadingToken } from "../../lib/readingStudy";
import { ReadingStudyCache } from "../../lib/readingStudyCache";
import { readCardDisplay } from "../../lib/reviewCard";
import type { DictResponse } from "../../lib/types";
import ReadingTextSelection from "../ReadingTextSelection";
import ReviewCardDetails from "../ReviewCardDetails";
import {
  type StudyProps,
  type ReviewFacts,
  isReadingAccount,
  mayClipWord,
} from "./model";

export function WordDetails(
  props: StudyProps & {
    wordAudio: ReactNode;
    passage: ReactNode;
    reviewTarget: string;
    onReviewFacts: (facts: ReviewFacts) => void;
    definitions: Map<string, DictResponse>;
    studyCache?: ReadingStudyCache;
    input: Parameters<typeof sentenceTranslation>[1];
    translation: string;
    loadTranslation?: () => Promise<string>;
    selectionStart: number;
    exportCard: (task: () => Promise<string>) => void;
    exporting: boolean;
  },
) {
  const {
    item,
    sentence,
    selection,
    onSelect,
    tokens,

    wordAudio,
    passage,
    repository,
    preferences,
    studyCache,
    input,
    translation,
    loadTranslation,
    selectionStart,
    definitions,
    reviewTarget,
    onReviewFacts,
    exportCard,
    exporting,
  } = props;
  const { token } = selection;

  const {
    cardItem,
    isJapanese,
    word,
    dictionary,
    dictionarySaved,
    dictionaryOffline,
    dictionaryError,
    setDictionarySaved,
    retryDictionary,
    noteInteraction,
  } = useWordDictionary(props, definitions, studyCache);
  const [dictionaryCopyError, setDictionaryCopyError] = useState<
    "save" | "change"
  >();
  const [showExamples, setShowExamples] = useState(false);
  const [notes, setNotes] = useState("");
  const [fragment, setFragment] = useState("");
  const [pieces, setPieces] = useState<RangeWord[]>([]);
  const [rangeChecked, setRangeChecked] = useState(false);
  const [fragmentFailed, setFragmentFailed] = useState(false);
  const [retryFragment, setRetryFragment] = useState(0);
  const selectedInput = {
    ...input,
    selected: token?.text,
    offset: selectionStart,
  };
  const missing = dictionary?.entries.length === 0;
  async function lookupPieces(choice: ReadingToken) {
    const words = await rangeWords(
      tokens,
      choice,
      async (term) => {
        const cached = await studyCache?.dictionary(item.lang, term);
        if (cached?.entries.length) return cached;
        const local = await offlineReadingDictionary
          .lookup(item.lang, term)
          .catch(() => undefined);
        if (local?.entries.length) return local;
        if (repository && !isReadingAccount(repository.scope)) return;
        const result = await readerDictionary(cardItem, term);
        if (result?.entries.length)
          await studyCache?.saveDictionary(item.lang, term, result);
        return result;
      },
      item.lang,
      offlineReadingDictionary.longest,
    );
    if (repository && !isReadingAccount(repository.scope))
      throw Error("Account changed. Reopen this book.");
    return words;
  }
  async function explainWords(
    choice: ReadingToken,
    words: RangeWord[],
    active = () => true,
  ) {
    const scope = repository?.scope ?? readingAccountScope();
    const translated = await loadTranslation?.().catch(() => undefined);
    if (!active() || !isReadingAccount(scope))
      throw Error("Selection changed.");
    const request = {
      ...input,
      selected: choice.text,
      offset: choice.textOffset,
      sentenceTranslation: translated,
    };
    const load = async () => {
      if (!active() || !isReadingAccount(scope))
        throw Error("Selection changed.");
      return explainSelection(request, words);
    };
    const key = JSON.stringify([item.episodeId, request, words]);
    return studyCache ? studyCache.selection(key, load) : load();
  }
  const checkRange =
    !!token?.characterSelection && !!dictionary?.entries.length;
  useEffect(() => {
    let alive = true;
    setFragment("");
    setPieces([]);
    setRangeChecked(false);
    setFragmentFailed(false);
    if ((missing || checkRange) && token && loadTranslation) {
      const choice = { ...token, textOffset: selectionStart };
      void lookupPieces(choice)
        .then(async (words) => {
          if (!alive) return;
          setPieces(words);
          setRangeChecked(true);
          if (!missing && !mayClipWord(words)) return;
          const result = await explainWords(choice, words, () => alive);
          if (alive) {
            setPieces(result.words);
            setFragment(result.text);
          }
        })
        .catch(() => {
          if (alive) {
            setRangeChecked(true);
            setFragmentFailed(true);
          }
        });
    }
    return () => {
      alive = false;
    };
  }, [
    checkRange,
    missing,
    input,
    token?.text,
    selectionStart,
    retryFragment,
    loadTranslation,
  ]);

  const selectedWords = useMemo(() => {
    if (token?.characterSelection !== "range" || selectionStart < 0) return [];
    const end = selectionStart + token.text.length;
    let offset = 0;
    return tokens.flatMap((part) => {
      const start = offset;
      offset += part.text.length;
      if (
        !part.lemma ||
        start < selectionStart ||
        offset > end ||
        part.text === token.text
      )
        return [];
      return [{ ...part, textOffset: start, exactLookup: true }];
    });
  }, [tokens, token, selectionStart]);
  const checkingRange = checkRange && !rangeChecked;
  const contextual = missing || (checkRange && mayClipWord(pieces));
  const shownDictionary = !contextual && !checkingRange ? dictionary : null;
  const entry =
    shownDictionary?.entries.length === 1
      ? shownDictionary.entries[0]
      : undefined;
  const studyReading = isJapanese
    ? verifiedReading(token, shownDictionary ?? undefined)
    : token?.reading ||
      (token?.characterSelection === "range" && entry?.readings.length === 1
        ? entry.readings[0]
        : undefined);
  const pronunciationNote =
    token && isJapanese ? readingNote(token.text, studyReading) : undefined;
  const occurrence = useMemo(
    () =>
      isJapanese && token?.text
        ? { text: token.text, offset: selectionStart, reading: studyReading }
        : undefined,
    [isJapanese, token?.text, selectionStart, studyReading],
  );
  useEffect(() => {
    if (shownDictionary?.entries.length) {
      const senses = new Set(
        shownDictionary.entries.flatMap((entry) =>
          entry.senses.map((sense) => sense.glosses.join(", ")).filter(Boolean),
        ),
      );
      onReviewFacts({
        target: reviewTarget,
        whole: true,
        meaning: senses.size === 1 ? [...senses][0] : "",
      });
    } else if (rangeChecked) {
      onReviewFacts({
        target: reviewTarget,
        whole: !mayClipWord(pieces),
        meaning: fragment.split("\n\n")[0],
      });
    }
  }, [
    reviewTarget,
    shownDictionary,
    rangeChecked,
    pieces,
    fragment,
    onReviewFacts,
  ]);
  return (
    <div
      className="reading-dictionary"
      onPointerDownCapture={noteInteraction}
      onClickCapture={noteInteraction}
      onFocusCapture={noteInteraction}
    >
      {token && (
        <DictionaryHeadword
          variant="study"
          lang={item.lang}
          term={token.text}
          reading={studyReading}
          audio={wordAudio}
        />
      )}
      {/* Keep the word buttons in place while definitions and kanji load. */}
      {passage}
      {pronunciationNote && (
        <p className="reading-small">{pronunciationNote}</p>
      )}
      {token?.lemma &&
        token.lemma !== token.text &&
        !!shownDictionary?.entries.length && (
          <p className="reading-small">
            Dictionary form <span lang={item.lang}>{token.lemma}</span>
          </p>
        )}
      {token?.expressionBase && (
        <p className="reading-small">
          Matched a longer expression.{" "}
          <button
            onClick={() =>
              onSelect({ ...token.expressionBase!, exactLookup: true })
            }
          >
            Look up only {token.expressionBase.text}
          </button>
        </p>
      )}

      {dictionaryError && (
        <div role="alert" className="reading-error">
          {dictionarySaved || dictionaryOffline
            ? "Could not refresh. Your saved definition is still available."
            : "Couldn’t load the dictionary."}{" "}
          <button onClick={retryDictionary}>Retry dictionary</button>
        </div>
      )}
      {token && ((!dictionary && !dictionaryError) || checkingRange) && (
        <p role="status">
          <LoadingLabel>
            {checkingRange ? "Checking selection…" : "Looking up word…"}
          </LoadingLabel>
        </p>
      )}
      {contextual && (
        <section aria-label="Phrase in context" className="reader-phrase-note">
          <h3>Phrase in context</h3>
          <SelectionMeaning text={fragment} words={pieces} lang={item.lang} />
          {!fragment &&
            (fragmentFailed ? (
              <button onClick={() => setRetryFragment((n) => n + 1)}>
                Retry phrase explanation
              </button>
            ) : (
              <p role="status">
                <LoadingLabel>
                  Checking how this selection fits the sentence…
                </LoadingLabel>
              </p>
            ))}
        </section>
      )}
      {shownDictionary && (
        <DictionaryMeanings
          reading={studyReading}
          data={shownDictionary}
          offline={dictionaryOffline}
        />
      )}
      {token && (dictionaryError || (shownDictionary && studyCache)) && (
        <details className="reading-study-disclosure">
          <summary>Dictionary details</summary>
          <section aria-label="Dictionary details">
            {dictionaryError && <p>{dictionaryError}</p>}
            {shownDictionary && studyCache && (
              <DictionaryCopyButton
                cache={studyCache}
                data={shownDictionary}
                lang={item.lang}
                term={word}
                saved={dictionarySaved}
                onSavedChange={setDictionarySaved}
                onError={setDictionaryCopyError}
              />
            )}
            {dictionaryCopyError && (
              <p role="alert">
                {dictionaryCopyError === "save"
                  ? "Couldn’t save this definition offline."
                  : "Couldn’t change the saved definition."}
              </p>
            )}
          </section>
        </details>
      )}
      {token && isJapanese && (
        <OfflineKanjiDetails
          term={/\p{Script=Han}/u.test(token.text) ? token.text : word}
          mnemonics
        />
      )}
      {selectedWords.length > 0 && !contextual && (
        <section
          className="coast-phrase-words"
          aria-label="Words in this selection"
        >
          <h3>Words in this selection</h3>
          {selectedWords.map((word) => (
            <button
              type="button"
              className="coast-sheet-row"
              key={word.textOffset}
              onClick={() => onSelect(word)}
            >
              <span lang={item.lang}>
                <strong>{word.text}</strong>
                {word.reading && word.reading !== word.text && (
                  <small>{word.reading}</small>
                )}
              </span>
            </button>
          ))}
        </section>
      )}
      {item.lang.startsWith("ja") && <ReadingOfflineDictionary compact />}
      <div className="coast-tools">
        <ReadingTextSelection
          key={`questions:${reviewTarget}`}
          text={sentence.text}
          lang={item.lang}
          tokens={tokens}
          words={sentence.words}
          token={token}
          onSelect={onSelect}
          onTranslate={
            loadTranslation
              ? async (choice) =>
                  explainWords(choice, await lookupPieces(choice))
              : undefined
          }
        />
      </div>
      {token &&
        !contextual &&
        (shownDictionary || dictionaryError) &&
        !preferences.automaticExamples &&
        !showExamples && (
          <button
            className="reader-details-button"
            onClick={() => setShowExamples(true)}
          >
            Show examples and AI explanation
          </button>
        )}
      {token &&
        !contextual &&
        (shownDictionary || dictionaryError) &&
        (preferences.automaticExamples || showExamples) && (
          <ReviewCardDetails
            key={JSON.stringify([reviewTarget, studyReading])}
            item={cardItem}
            occurrence={occurrence}
            kanjiFirst
            onStudyNotes={setNotes}
            studyCache={studyCache}
            studyContext={input.context}
            display={{
              ...readCardDisplay(),
              ...(occurrence && occurrence.text !== cardItem.focus
                ? { reading: false, pitch: false, furigana: false }
                : {}),
              screenshot: false,
              audio: false,
              meaning: !dictionary?.entries.length,
              kanji: false,
              examples: true,
              context: true,
            }}
          />
        )}
      <WordAnkiExport
        study={props}
        dictionary={shownDictionary}
        reading={studyReading}
        exportCard={exportCard}
        exporting={exporting}
      />
      <ReaderQuestions
        key={`selection:${reviewTarget}`}
        sentenceOnly={!token}
        input={selectedInput}
        reading={isJapanese ? studyReading : undefined}
        notes={[
          JSON.stringify({
            surface: token?.text,
            surfaceReading: studyReading,
            headword: shownDictionary?.term,
            entries: shownDictionary?.entries.slice(0, 3).map((entry) => ({
              readings: entry.readings,
              glosses: entry.senses.slice(0, 3).map((s) => s.glosses[0]),
            })),
          }),
          JSON.stringify(pieces),
          JSON.stringify({ translation, fragment, generatedStudyNotes: notes }),
        ].join("\n")}
      />
    </div>
  );
}
