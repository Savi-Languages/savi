import LoadingLabel from "./LoadingLabel";
import { useEffect, useMemo, useRef, useState } from "react";
import { ApiError } from "../lib/api";
import { matchesLanguage } from "../lib/languageTag";
import { toSaviError, type SaviError } from "../lib/saviError";
import FaultNotice from "./FaultNotice";
import {
  rangeWords,
  readerDictionary,
  type RangeWord,
} from "../lib/readerDictionary";
import {
  explainSelection,
  readingContext,
  sentenceTranslation,
} from "../lib/readerAssistant";
import ReaderQuestions from "./ReaderQuestions";
import ReaderAnswerText from "./ReaderAnswerText";
import { offlineReadingDictionary } from "../lib/offlineReadingDictionary";
import DictionaryMeanings from "./DictionaryMeanings";
import { verifiedReading } from "../lib/readerPronunciation";
import OfflineKanjiDetails from "./OfflineKanjiDetails";
import type { ReadingSentence } from "../lib/reading";
import { readingExpression } from "../lib/readingExpression";
import type { ReadingPreferences } from "../lib/readingPreferences";
import {
  readingAccountScope,
  type ReadingRepository,
} from "../lib/readingRepository";
import {
  markReadingKnown,
  saveReadingTarget,
  type ReadingToken,
} from "../lib/readingStudy";
import { ReadingStudyCache } from "../lib/readingStudyCache";
import { readCardDisplay } from "../lib/reviewCard";
import type { DictResponse } from "../lib/types";
import type { WatchReviewItem } from "../lib/watchReview";
import Icon from "./Icon";
import ReadingDialog from "./ReadingDialog";
import ReadingTextSelection from "./ReadingTextSelection";
import ReviewCardDetails from "./ReviewCardDetails";
import "../reading.css";

interface StudyProps {
  repository?: ReadingRepository;
  preferences: ReadingPreferences;
  item: WatchReviewItem;
  cardEpisodeId?: string;
  sentence: ReadingSentence;
  passages?: readonly { text: string }[];
  selection: { index: number; token?: ReadingToken };
  onSelect: (token: ReadingToken) => void;
  tokens: ReadingToken[];
  bookmarked?: boolean;
  onBookmark?: () => void;
  playClip?: (startMs: number, endMs: number) => Promise<void>;
  onClose: () => void;
  onSaved: (message: string) => void;
  contextReady?: boolean;
}

export default function WordStudyDialog(props: StudyProps) {
  const {
    item,
    sentence,
    passages,
    selection,
    onSelect,
    tokens,
    playClip,
    repository,
    preferences,
    onClose,
    onSaved,
    contextReady = true,
  } = props;
  const { index, token } = selection;
  const target = JSON.stringify([
    token?.text,
    token?.lemma,
    token?.textOffset,
    token?.exactLookup,
  ]);
  const definitions = useMemo(
    () => new Map<string, DictResponse>(),
    [repository, item.lang, sentence.text],
  );
  const current = useRef(target);
  current.current = target;
  const tokenOffsets = useMemo(() => {
    let offset = 0;
    return tokens.map((word) => {
      const start = offset;
      offset += word.text.length;
      return start;
    });
  }, [tokens]);
  const selectionStart =
    token?.textOffset ?? (token ? sentence.text.indexOf(token.text) : -1);
  const quoteText = (word: ReadingToken, i: number) => {
    if (!token) return word.text;
    const from = Math.max(0, selectionStart - tokenOffsets[i]);
    const to = Math.min(
      word.text.length,
      selectionStart + token.text.length - tokenOffsets[i],
    );
    if (to <= from) return word.text;
    return (
      <>
        {word.text.slice(0, from)}
        <span className="reading-selected-word">
          {word.text.slice(from, to)}
        </span>
        {word.text.slice(to)}
      </>
    );
  };
  const studyCache = useMemo(
    () => repository && new ReadingStudyCache(repository),
    [repository],
  );
  const [retryTranslation, setRetryTranslation] = useState(0);
  const [translationFailed, setTranslationFailed] = useState(false);
  const nearby = passages ? "" : (item.context ?? []).join("\n");
  const context = useMemo(
    () =>
      passages
        ? readingContext(passages, index, preferences.fullStudyContext === true)
        : nearby,
    [passages, index, preferences.fullStudyContext, nearby],
  );
  const input = useMemo(
    () => ({
      lang: item.lang,
      sentence: sentence.text,
      context,
    }),
    [item.lang, sentence.text, context],
  );
  const [translation, setTranslation] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{
    target: string;
    result: string | SaviError;
  } | null>(null);
  useEffect(() => {
    let alive = true;
    setTranslation("");
    setTranslationFailed(false);
    if (!contextReady) return;
    const scope = repository?.scope ?? readingAccountScope();
    const cacheKey = JSON.stringify([
      "contextual-translation-v3",
      item.episodeId,
      index,
      input,
    ]);
    void (async () => {
      const cached = await studyCache?.translation(item.lang, "en", cacheKey);
      if (!alive) return;
      const text = cached ?? (await sentenceTranslation(scope, input));
      if (!alive || (repository && readingAccountScope() !== scope)) return;
      setTranslation(text);
      if (!cached)
        await studyCache?.saveTranslation(item.lang, "en", cacheKey, text);
    })().catch(() => {
      if (alive) setTranslationFailed(true);
    });
    return () => {
      alive = false;
    };
  }, [
    studyCache,
    input,
    item.episodeId,
    index,
    retryTranslation,
    repository,
    contextReady,
  ]);
  function saved(text: string) {
    setNotice({ target, result: text });
    onSaved(text);
  }
  async function run(task: () => Promise<unknown>, code = "save_failed") {
    if (busy) return;
    setBusy(true);
    setNotice(null);
    try {
      await task();
    } catch (e) {
      setNotice({
        target,
        result: toSaviError(e, { component: "ui.wordStudy", code }),
      });
    } finally {
      setBusy(false);
    }
  }
  const feedback = notice?.target === target && (
    <div className="study-action-feedback">
      {typeof notice.result === "string" ? (
        <p role="status">{notice.result}</p>
      ) : (
        <FaultNotice fault={notice.result} />
      )}
    </div>
  );
  const actions = token && (
    <div className="reading-dictionary-actions">
      <button
        disabled={busy}
        onClick={() =>
          void run(async () => {
            await saveReadingTarget(item, false);
            saved("Saved to your Savi bookmarks.");
          })
        }
      >
        Save word
      </button>
      <button
        className="reading-primary"
        disabled={busy}
        onClick={() =>
          void run(async () => {
            await saveReadingTarget(item, true);
            saved("Added to Savi review.");
          })
        }
      >
        Learn this word
      </button>
      <button
        disabled={busy}
        onClick={() =>
          void run(async () => {
            await markReadingKnown(item);
            onSaved("Marked known in your Savi vocabulary.");
            if (current.current === target) onClose();
          })
        }
      >
        Mark known
      </button>
    </div>
  );
  return (
    <ReadingDialog
      title={token?.text ?? `Passage ${index + 1}`}
      onClose={onClose}
      sheet
      footer={
        (actions || feedback) && (
          <>
            {feedback}
            {actions}
          </>
        )
      }
    >
      <div className="reading-dictionary">
        <div className="reading-quote-card">
          <p lang={item.lang} className="reading-quote">
            {tokens.map((word, i) =>
              word.lemma ? (
                <button
                  key={i}
                  className="reading-word"
                  aria-label={
                    `${word.text}${word.reading ? ` (${word.reading})` : ""}` +
                    ": look up"
                  }
                  onClick={() =>
                    onSelect({
                      ...word,
                      textOffset: tokenOffsets[i],
                      exactLookup: true,
                    })
                  }
                >
                  {quoteText(word, i)}
                </button>
              ) : (
                <span key={i}>{quoteText(word, i)}</span>
              ),
            )}
          </p>
          {playClip && sentence.startMs !== undefined && (
            <button
              className="reading-quote-play bg-accent"
              aria-label="Play sentence"
              disabled={busy}
              onClick={() =>
                void run(
                  () => playClip(sentence.startMs!, sentence.endMs!),
                  "playback_failed",
                )
              }
            >
              <Icon name="play" />
            </button>
          )}
        </div>
        <section
          className="reader-translation"
          aria-label="Sentence translation"
        >
          {translation ||
            (translationFailed ? (
              <button onClick={() => setRetryTranslation((n) => n + 1)}>
                Retry sentence translation
              </button>
            ) : (
              <span role="status">
                <LoadingLabel>Translating sentence…</LoadingLabel>
              </span>
            ))}
        </section>
        <WordDetails
          key={target}
          {...props}
          input={input}
          definitions={definitions}
          studyCache={studyCache}
          translation={translation}
          selectionStart={selectionStart}
        />
        {!token && (
          <button
            disabled={busy}
            onClick={() =>
              void run(async () => {
                await saveReadingTarget(item, false);
                saved("Passage saved to your Savi bookmarks.");
              })
            }
          >
            Save passage
          </button>
        )}
        {busy && (
          <p role="status">
            <LoadingLabel>Working…</LoadingLabel>
          </p>
        )}
      </div>
    </ReadingDialog>
  );
}

function WordDetails({
  item,
  cardEpisodeId,
  sentence,
  selection,
  onSelect,
  tokens,
  bookmarked,
  onBookmark,
  playClip,
  repository,
  preferences,
  studyCache,
  input,
  translation,
  selectionStart,
  definitions,
}: StudyProps & {
  definitions: Map<string, DictResponse>;
  studyCache?: ReadingStudyCache;
  input: Parameters<typeof sentenceTranslation>[1];
  translation: string;
  selectionStart: number;
}) {
  const { index, token } = selection;
  const cardItem = cardEpisodeId ? { ...item, episodeId: cardEpisodeId } : item;
  const isJapanese = matchesLanguage(item.lang, "ja");

  const interacted = useRef(false);
  const [dictionarySaved, setDictionarySaved] = useState(false);
  const [dictionaryOffline, setDictionaryOffline] = useState(false);
  const [showExamples, setShowExamples] = useState(false);
  const [notes, setNotes] = useState("");
  const [fragment, setFragment] = useState("");
  const [pieces, setPieces] = useState<RangeWord[]>([]);
  const [fragmentFailed, setFragmentFailed] = useState(false);
  const [retryFragment, setRetryFragment] = useState(0);
  const selectedInput = {
    ...input,
    selected: token?.text,
    offset: selectionStart,
  };
  const [dictionaryError, setDictionaryError] = useState("");
  const [lookupRevision, setLookupRevision] = useState(0);
  const word = token?.lemma ?? token?.text ?? "";
  const [dictionary, setDictionary] = useState<DictResponse | null>(
    () => definitions.get(word) ?? null,
  );
  const [clipError, setClipError] = useState(false);
  useEffect(() => {
    let alive = true;
    setDictionaryError("");
    setDictionarySaved(false);
    setDictionaryOffline(false);
    if (token) {
      void (async () => {
        const cached =
          definitions.get(word) ??
          (await studyCache?.dictionary(item.lang, word));
        if (!alive) return;
        if (cached) {
          definitions.set(word, cached);
          setDictionary(cached);
          setDictionarySaved(true);
        }
        if (
          isJapanese &&
          token.textOffset !== undefined &&
          !token.exactLookup
        ) {
          const match = await offlineReadingDictionary
            .longest(sentence.text.slice(token.textOffset))
            .catch(() => null);
          if (
            !alive ||
            (repository && readingAccountScope() !== repository.scope)
          )
            return;
          if (
            !interacted.current &&
            match &&
            match.term.startsWith(token.text) &&
            match.term.length > token.text.length
          ) {
            onSelect({
              ...readingExpression(match.term, token.textOffset, tokens),
              expressionBase: token,
              reading: match.entries[0]?.readings[0],
            });
            return;
          }
        }
        if (cached && !lookupRevision) return;
        const offline = await offlineReadingDictionary
          .lookup(item.lang, word)
          .catch(() => null);
        if (!alive) return;
        if (offline?.entries.length) {
          definitions.set(word, offline);
          setDictionary(offline);
          setDictionaryOffline(true);
          void studyCache
            ?.saveDictionary(item.lang, word, offline)
            .catch(() => {});
          if (!lookupRevision) return;
        }
        let result: DictResponse;
        try {
          result = await readerDictionary(cardItem, word);
        } catch (e) {
          if (!(e instanceof ApiError) || e.status !== 404) throw e;
          result = { lang: item.lang, term: word, entries: [] };
        }
        if (
          !alive ||
          (repository && readingAccountScope() !== repository.scope)
        )
          return;
        definitions.set(word, result);
        setDictionary(result);
        const saved = await studyCache?.saveDictionary(item.lang, word, result);
        if (alive) {
          setDictionarySaved(!!saved);
          setDictionaryOffline(false);
        }
      })().catch((error) => {
        if (alive)
          setDictionaryError(
            error instanceof Error
              ? error.message
              : "Check your connection and retry.",
          );
      });
    }
    return () => {
      alive = false;
    };
  }, [item.lang, token, lookupRevision, studyCache]);
  const missing = dictionary?.entries.length === 0;
  const visiblePieces = pieces.filter(
    (p) =>
      p.meaning || (p.reading && p.reading !== p.word) || p.selected !== p.word,
  );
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
        if (repository && readingAccountScope() !== repository.scope) return;
        return readerDictionary(cardItem, term);
      },
      item.lang,
      offlineReadingDictionary.longest,
    );
    if (repository && readingAccountScope() !== repository.scope)
      throw Error("Account changed. Reopen this book.");
    return words;
  }
  useEffect(() => {
    let alive = true;
    setFragment("");
    setPieces([]);
    setFragmentFailed(false);
    if (missing && token) {
      void lookupPieces({ ...token, textOffset: selectionStart })
        .then((words) => {
          if (!alive) return;
          setPieces(words);
          return explainSelection(
            { ...input, selected: token.text, offset: selectionStart },
            words,
          );
        })
        .then((result) => {
          if (alive && result) {
            setPieces(result.words);
            setFragment(result.text);
          }
        })
        .catch(() => {
          if (alive) setFragmentFailed(true);
        });
    }
    return () => {
      alive = false;
    };
  }, [missing, input, token?.text, selectionStart, retryFragment]);
  return (
    <div
      className="reading-dictionary"
      onPointerDownCapture={() => {
        interacted.current = true;
      }}
      onClickCapture={() => {
        interacted.current = true;
      }}
      onFocusCapture={() => {
        interacted.current = true;
      }}
    >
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
      <ReadingTextSelection
        text={sentence.text}
        lang={item.lang}
        tokens={tokens}
        token={token}
        onSelect={onSelect}
        onTranslate={async (choice) => {
          const words = await lookupPieces(choice);
          const result = await explainSelection(
            { ...input, selected: choice.text, offset: choice.textOffset },
            words,
          );
          return result.text;
        }}
      />
      {dictionaryError && (
        <div role="alert" className="reading-error">
          {dictionarySaved || dictionaryOffline
            ? "Could not refresh. Your saved definition is still available."
            : "Couldn’t load the dictionary."}{" "}
          <button onClick={() => setLookupRevision((n) => n + 1)}>
            Retry dictionary
          </button>
          <details>
            <summary>Dictionary details</summary>
            <p>{dictionaryError}</p>
          </details>
        </div>
      )}
      {token && !dictionary && !dictionaryError && (
        <p role="status">
          <LoadingLabel>Looking up word…</LoadingLabel>
        </p>
      )}
      {missing && (
        <section aria-label="Phrase in context" className="reader-phrase-note">
          <h3>Phrase in context</h3>
          {fragment && (
            <div className="reader-phrase-meaning">
              {fragment.split("\n\n").map((paragraph, i) => (
                <p key={i}>
                  <ReaderAnswerText text={paragraph} />
                </p>
              ))}
            </div>
          )}
          {visiblePieces.length > 0 && (
            <dl
              aria-label="Words in your selection"
              className="reader-phrase-words"
            >
              {visiblePieces.map((part, i) => (
                <div key={i}>
                  <dt lang={item.lang}>
                    {part.word}
                    {part.reading && part.reading !== part.word && (
                      <small>{part.reading}</small>
                    )}
                  </dt>
                  <dd>
                    {part.meaning}
                    {part.selected !== part.word && (
                      <span>
                        Selected: <b lang={item.lang}>{part.selected}</b>
                      </span>
                    )}
                  </dd>
                </div>
              ))}
            </dl>
          )}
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
      {dictionary && (
        <DictionaryMeanings data={dictionary} offline={dictionaryOffline} />
      )}
      {token && isJapanese && (
        <OfflineKanjiDetails
          term={/\p{Script=Han}/u.test(token.text) ? token.text : word}
          mnemonics
        />
      )}
      <div className="reading-dictionary-actions">
        {!token && onBookmark && (
          <button
            aria-label={
              `${bookmarked ? "Remove" : "Add"} bookmark for ` +
              `passage ${index + 1}`
            }
            aria-pressed={bookmarked}
            onClick={onBookmark}
          >
            <Icon name="star" /> {bookmarked ? "Bookmarked" : "Bookmark"}
          </button>
        )}
        {playClip && token?.startMs !== undefined && (
          <button
            onClick={() =>
              void playClip(token.startMs!, token.endMs!)
                .then(() => setClipError(false))
                .catch(() => setClipError(true))
            }
          >
            Play word
          </button>
        )}
      </div>
      {clipError && <p role="alert">Couldn’t play this word.</p>}
      {token &&
        !missing &&
        (dictionary || dictionaryError) &&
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
        !missing &&
        (dictionary || dictionaryError) &&
        (preferences.automaticExamples || showExamples) && (
          <ReviewCardDetails
            item={cardItem}
            kanjiFirst
            onStudyNotes={setNotes}
            studyContext={input.context}
            display={{
              ...readCardDisplay(),
              screenshot: false,
              audio: false,
              meaning: !dictionary?.entries.length,
              kanji: false,
              examples: true,
              context: true,
            }}
          />
        )}
      <ReaderQuestions
        input={selectedInput}
        reading={
          isJapanese
            ? verifiedReading(token, dictionary ?? undefined)
            : undefined
        }
        notes={[
          JSON.stringify({
            surface: token?.text,
            surfaceReading: token?.reading,
            headword: dictionary?.term,
            entries: dictionary?.entries.slice(0, 3).map((entry) => ({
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
