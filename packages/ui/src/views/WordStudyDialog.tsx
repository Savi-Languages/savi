import { useEffect, useMemo, useState } from "react";
import { ApiError } from "../lib/api";
import {
  rangeWords,
  readerDictionary,
  type RangeWord,
} from "../lib/readerDictionary";
import {
  readerAnswer,
  readingContext,
  sentenceTranslation,
} from "../lib/readerAssistant";
import ReaderQuestions from "./ReaderQuestions";
import ReaderAnswerText from "./ReaderAnswerText";
import { offlineReadingDictionary } from "../lib/offlineReadingDictionary";
import { partOfSpeechLabel } from "../lib/partOfSpeech";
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

export default function WordStudyDialog({
  item,
  cardEpisodeId,
  sentence,
  passages,
  selection,
  onSelect,
  tokens,
  bookmarked,
  onBookmark,
  playClip,
  repository,
  preferences,
  onClose,
  onSaved,
}: {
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
}) {
  const { index, token } = selection;
  const cardItem = cardEpisodeId ? { ...item, episodeId: cardEpisodeId } : item;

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
  const [dictionarySaved, setDictionarySaved] = useState(false);
  const [dictionaryOffline, setDictionaryOffline] = useState(false);
  const [showExamples, setShowExamples] = useState(false);
  const [notes, setNotes] = useState("");
  const [retryTranslation, setRetryTranslation] = useState(0);
  const [translationFailed, setTranslationFailed] = useState(false);
  const [fragment, setFragment] = useState("");
  const [pieces, setPieces] = useState<RangeWord[]>([]);
  const [fragmentFailed, setFragmentFailed] = useState(false);
  const [retryFragment, setRetryFragment] = useState(0);
  const context = useMemo(
    () =>
      passages
        ? readingContext(passages, index, preferences.fullStudyContext === true)
        : (item.context ?? []).join("\n"),
    [passages, index, preferences.fullStudyContext, item.context],
  );
  const input = useMemo(
    () => ({
      lang: item.lang,
      sentence: sentence.text,
      context,
    }),
    [item.lang, sentence.text, context],
  );
  const selectedInput = {
    ...input,
    selected: token?.text,
    offset: selectionStart,
  };
  const [error, setError] = useState(""),
    [success, setSuccess] = useState(""),
    [dictionaryError, setDictionaryError] = useState(""),
    [lookupRevision, setLookupRevision] = useState(0),
    [busy, setBusy] = useState(false),
    [translation, setTranslation] = useState(""),
    [dictionary, setDictionary] = useState<DictResponse | null>(null);
  useEffect(() => {
    let alive = true;
    setDictionaryError("");
    setDictionary(null);
    setDictionarySaved(false);
    setDictionaryOffline(false);
    if (token) {
      const word = token.lemma ?? token.text;
      void (async () => {
        const cached = await studyCache?.dictionary(item.lang, word);
        if (!alive) return;
        if (cached) {
          setDictionary(cached);
          setDictionarySaved(true);
        }
        if (
          item.lang === "ja" &&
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
        const saved = await studyCache?.saveDictionary(item.lang, word, result);
        if (alive) {
          setDictionary(result);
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
  useEffect(() => {
    let alive = true;
    setTranslation("");
    setTranslationFailed(false);
    const scope = repository?.scope ?? readingAccountScope();
    const cacheKey = JSON.stringify([
      "contextual-translation-v2",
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
  }, [studyCache, input, item.episodeId, index, retryTranslation, repository]);
  const missing = dictionary?.entries.length === 0;
  async function lookupPieces(choice: ReadingToken) {
    if (item.lang !== "ja") return [];
    const words = await rangeWords(tokens, choice, async (term) => {
      const cached = await studyCache?.dictionary(item.lang, term);
      if (cached?.entries.length) return cached;
      const local = await offlineReadingDictionary
        .lookup(item.lang, term)
        .catch(() => undefined);
      if (local?.entries.length) return local;
      if (repository && readingAccountScope() !== repository.scope) return;
      return readerDictionary(cardItem, term);
    });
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
          if (!alive) return "";
          setPieces(words);
          return readerAnswer(
            "fragment",
            {
              ...input,
              selected: token.text,
              offset: selectionStart,
            },
            [],
            "",
            JSON.stringify(words),
          );
        })
        .then((text) => {
          if (alive) setFragment(text);
        })
        .catch(() => {
          if (alive) setFragmentFailed(true);
        });
    }
    return () => {
      alive = false;
    };
  }, [missing, input, token?.text, selectionStart, retryFragment]);
  async function run(task: () => Promise<unknown>) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await task();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <ReadingDialog
      title={token?.text ?? `Passage ${index + 1}`}
      onClose={onClose}
      sheet
      footer={
        token ? (
          <div className="reading-dictionary-actions">
            <button
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  await saveReadingTarget(item, false);
                  setSuccess("Saved to your Savi bookmarks.");
                  onSaved("Saved to your Savi bookmarks.");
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
                  setSuccess("Added to Savi review.");
                  onSaved("Added to Savi review.");
                })
              }
            >
              Learn this word
            </button>
            <button
              aria-label="Already know this word"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  await markReadingKnown(item);
                  onSaved("Marked known in your Savi vocabulary.");
                  onClose();
                })
              }
            >
              Mark known
            </button>
          </div>
        ) : undefined
      }
    >
      <div className="reading-dictionary">
        {success && (
          <p role="status" className="reading-study-success">
            {success}
          </p>
        )}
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
                    onSelect({ ...word, textOffset: tokenOffsets[i] })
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
                void run(() => playClip(sentence.startMs!, sentence.endMs!))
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
              <span role="status">Translating sentence…</span>
            ))}
        </section>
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
          onTranslate={async (choice) =>
            readerAnswer(
              "phrase",
              {
                ...input,
                selected: choice.text,
                offset: choice.textOffset,
              },
              [],
              "",
              JSON.stringify(await lookupPieces(choice)),
            )
          }
        />
        {dictionaryError && (
          <p role="alert" className="reading-error">
            {dictionarySaved || dictionaryOffline
              ? "Could not refresh. Your saved definition is still available."
              : "Couldn’t load the dictionary."}{" "}
            <button onClick={() => setLookupRevision((n) => n + 1)}>
              Retry dictionary
            </button>
          </p>
        )}
        {token && !dictionary && !dictionaryError && (
          <p role="status">Looking up word…</p>
        )}
        {missing && (
          <section aria-label="Phrase in context">
            <h3>Phrase in context</h3>
            {pieces.length > 0 && (
              <ul aria-label="Words in your selection">
                {pieces.map((part, i) => (
                  <li key={i}>
                    <strong lang={item.lang}>{part.word}</strong>
                    {part.reading &&
                      part.reading !== part.word &&
                      " · " + part.reading}
                    {part.meaning && " · " + part.meaning}
                    {part.word !== part.selected &&
                      " (selected " + part.selected + ")"}
                  </li>
                ))}
              </ul>
            )}
            {(fragment && (
              <p className="reader-answer">
                <ReaderAnswerText text={fragment} />
              </p>
            )) ||
              (fragmentFailed ? (
                <button onClick={() => setRetryFragment((n) => n + 1)}>
                  Retry phrase explanation
                </button>
              ) : (
                <p role="status">
                  Checking how this selection fits the sentence…
                </p>
              ))}
          </section>
        )}
        {dictionary?.entries.map((entry, i) => (
          <section key={i}>
            <p className="reading-dict-reading">{entry.readings.join(" · ")}</p>
            {entry.senses.slice(0, 10).map((sense, j) => (
              <p key={j}>
                <small className="reading-dict-pos">
                  {sense.pos.map(partOfSpeechLabel).join(" · ")}{" "}
                </small>
                {sense.glosses.join("; ")}
              </p>
            ))}
          </section>
        ))}
        {item.lang === "ja" && !!dictionary?.entries.length && (
          <small>JMdict / EDRDG</small>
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
                void run(() => playClip(token.startMs!, token.endMs!))
              }
            >
              Play word
            </button>
          )}
        </div>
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
              display={{
                ...readCardDisplay(),
                screenshot: false,
                audio: false,
                meaning: true,
                kanji: true,
                examples: true,
                context: true,
              }}
            />
          )}
        <ReaderQuestions
          input={selectedInput}
          notes={[JSON.stringify(pieces), translation, fragment, notes].join(
            "\n",
          )}
        />
        {!token && (
          <button
            disabled={busy}
            onClick={() =>
              void run(async () => {
                await saveReadingTarget(item, false);
                onSaved("Passage saved to your Savi bookmarks.");
              })
            }
          >
            Save passage
          </button>
        )}
        {busy && <p role="status">Working…</p>}
        {error && (
          <p role="alert" className="reading-error">
            {error}
          </p>
        )}
      </div>
    </ReadingDialog>
  );
}
