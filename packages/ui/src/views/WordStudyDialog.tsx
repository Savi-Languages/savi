import LoadingLabel from "./LoadingLabel";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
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
import SelectionMeaning from "./SelectionMeaning";
import { learnerKey, observe } from "../lib/localEvidence";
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

type StudyAction = "save" | "learn" | "known" | "play" | "word-audio";

interface ReviewFacts {
  target: string;
  meaning: string;
  whole: boolean;
}

function mayClipWord(words: RangeWord[]) {
  return words.some(
    (word) => word.selectedOffset !== undefined || word.uncertainBoundary,
  );
}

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
    item.episodeId,
    item.lang,
    index,
    token?.characterSelection,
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
  const [pending, setPending] = useState<{
    kind: StudyAction;
    target: string;
  } | null>(null);
  const busy = pending !== null;
  const action = pending?.target === target ? pending.kind : null;
  const [notice, setNotice] = useState<{
    target: string;
    result: string | SaviError;
  } | null>(null);
  // A range lookup can finish before the translation at the top of the
  // sheet. Both use this same request, including a saved offline result.
  const loadTranslation = useMemo(() => {
    if (!contextReady) return;
    const scope = repository?.scope ?? readingAccountScope();
    const key = (version: number) =>
      JSON.stringify([
        `contextual-translation-v${version}`,
        item.episodeId,
        index,
        input,
      ]);
    const cacheKey = key(4);
    let pending: Promise<string> | undefined;
    const load = async () => {
      const cached = await studyCache?.translation(input.lang, "en", cacheKey);
      if (readingAccountScope() !== scope) throw Error("Account changed.");
      if (cached) return cached;
      let text: string;
      try {
        text = await sentenceTranslation(scope, input);
      } catch (error) {
        if (readingAccountScope() !== scope) throw error;
        // Retain older device-only study material when the service is offline.
        // An online visit will refresh it using the separated subtitle context.
        const previous = await studyCache?.translation(
          input.lang,
          "en",
          key(3),
        );
        if (readingAccountScope() !== scope || !previous) throw error;
        return previous;
      }
      if (readingAccountScope() !== scope) throw Error("Account changed.");
      await studyCache
        ?.saveTranslation(input.lang, "en", cacheKey, text)
        .catch(() => false);
      if (readingAccountScope() !== scope) throw Error("Account changed.");
      return text;
    };
    return (retry = false) => {
      if (!pending || retry) pending = load();
      return pending;
    };
  }, [studyCache, input, item.episodeId, index, repository, contextReady]);
  useEffect(() => {
    let alive = true;
    setTranslation("");
    setTranslationFailed(false);
    void loadTranslation?.(retryTranslation > 0).then(
      (text) => {
        if (alive) setTranslation(text);
      },
      () => {
        if (alive) setTranslationFailed(true);
      },
    );
    return () => {
      alive = false;
    };
  }, [loadTranslation, retryTranslation]);
  function saved(text: string) {
    setNotice({ target, result: text });
    onSaved(text);
  }
  async function run(
    action: StudyAction,
    task: () => Promise<unknown>,
    code = "save_failed",
  ) {
    if (busy) return;
    setPending({ kind: action, target });
    setNotice(null);
    try {
      await task();
    } catch (e) {
      setNotice({
        target,
        result: toSaviError(e, { component: "ui.wordStudy", code }),
      });
    } finally {
      setPending(null);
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
  const [facts, setFacts] = useState<ReviewFacts>();
  const targetFacts = facts?.target === target ? facts : undefined;
  const reviewItem =
    targetFacts?.meaning &&
    new TextEncoder().encode(targetFacts.meaning).length <= 8_000
      ? { ...item, meaning: targetFacts.meaning }
      : item;
  const isRange =
    token?.characterSelection === "range" || targetFacts?.whole === false;
  const actions = token && (
    <div className="reading-dictionary-actions">
      <button
        disabled={busy}
        onClick={() =>
          void run("save", async () => {
            await saveReadingTarget(reviewItem, false);
            saved("Saved to your Savi bookmarks.");
          })
        }
      >
        {action === "save" ? (
          <LoadingLabel>Saving…</LoadingLabel>
        ) : isRange ? (
          "Save selection"
        ) : (
          "Save word"
        )}
      </button>
      <button
        className="reading-primary"
        disabled={busy}
        onClick={() =>
          void run("learn", async () => {
            await saveReadingTarget(reviewItem, true);
            saved("Added to Savi review.");
          })
        }
      >
        {action === "learn" ? (
          <LoadingLabel>Adding…</LoadingLabel>
        ) : isRange ? (
          "Review selection"
        ) : (
          "Learn this word"
        )}
      </button>
      <button
        disabled={busy || (token.characterSelection && !targetFacts?.whole)}
        title={
          token.characterSelection && !targetFacts?.whole
            ? "Mark a complete word or phrase as known"
            : undefined
        }
        onClick={() =>
          void run("known", async () => {
            await markReadingKnown(reviewItem);
            onSaved("Marked known in your Savi vocabulary.");
            if (current.current === target) onClose();
          })
        }
      >
        {action === "known" ? (
          <LoadingLabel>Marking…</LoadingLabel>
        ) : (
          "Mark known"
        )}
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
          {playClip &&
            sentence.startMs !== undefined &&
            sentence.endMs !== undefined && (
              <button
                className="reading-quote-play bg-accent"
                aria-label={
                  action === "play"
                    ? "Starting sentence audio"
                    : "Play sentence"
                }
                aria-busy={action === "play" || undefined}
                disabled={busy}
                onClick={() =>
                  void run(
                    "play",
                    () => playClip(sentence.startMs!, sentence.endMs!),
                    "playback_failed",
                  )
                }
              >
                {action === "play" ? (
                  <span aria-hidden="true" className="savi-loading-mark" />
                ) : (
                  <Icon name="play" />
                )}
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
          reviewTarget={target}
          onReviewFacts={setFacts}
          studyCache={studyCache}
          translation={translation}
          loadTranslation={loadTranslation}
          selectionStart={selectionStart}
          wordAudio={
            playClip &&
            token?.startMs !== undefined &&
            token.endMs !== undefined && (
              <button
                disabled={busy}
                aria-busy={action === "word-audio" || undefined}
                onClick={() =>
                  void run(
                    "word-audio",
                    () => playClip(token.startMs!, token.endMs!),
                    "playback_failed",
                  )
                }
              >
                {action === "word-audio" ? (
                  <LoadingLabel>Starting word audio…</LoadingLabel>
                ) : (
                  "Play word"
                )}
              </button>
            )
          }
        />
        {!token && (
          <button
            disabled={busy}
            onClick={() =>
              void run("save", async () => {
                await saveReadingTarget(item, false);
                saved("Passage saved to your Savi bookmarks.");
              })
            }
          >
            {action === "save" ? (
              <LoadingLabel>Saving…</LoadingLabel>
            ) : (
              "Save passage"
            )}
          </button>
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
  wordAudio,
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
}: StudyProps & {
  wordAudio: ReactNode;
  reviewTarget: string;
  onReviewFacts: (facts: ReviewFacts) => void;
  definitions: Map<string, DictResponse>;
  studyCache?: ReadingStudyCache;
  input: Parameters<typeof sentenceTranslation>[1];
  translation: string;
  loadTranslation?: () => Promise<string>;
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
  const [rangeChecked, setRangeChecked] = useState(false);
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
  useEffect(() => {
    if (
      !isJapanese ||
      !word ||
      !dictionary?.entries.length ||
      token?.characterSelection === "range"
    )
      return;
    const owner = learnerKey();
    const timer = setTimeout(() => {
      if (!document.hidden) observe(owner, [word], "reading", "lookup");
    }, 1500);
    return () => clearTimeout(timer);
  }, [word, dictionary, isJapanese, token?.characterSelection]);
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
        // Finish the device write before presenting a newly fetched result.
        // A navigation immediately after reading it can then reopen it offline.
        const saved = await studyCache
          ?.saveDictionary(item.lang, word, result)
          .catch(() => false);
        if (
          !alive ||
          (repository && readingAccountScope() !== repository.scope)
        )
          return;
        definitions.set(word, result);
        setDictionary(result);
        setDictionarySaved(!!saved);
        setDictionaryOffline(false);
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
        const result = await readerDictionary(cardItem, term);
        if (result?.entries.length)
          await studyCache?.saveDictionary(item.lang, term, result);
        return result;
      },
      item.lang,
      offlineReadingDictionary.longest,
    );
    if (repository && readingAccountScope() !== repository.scope)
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
    if (!active() || readingAccountScope() !== scope)
      throw Error("Selection changed.");
    const request = {
      ...input,
      selected: choice.text,
      offset: choice.textOffset,
      sentenceTranslation: translated,
    };
    const load = async () => {
      if (!active() || readingAccountScope() !== scope)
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

  const checkingRange = checkRange && !rangeChecked;
  const contextual = missing || (checkRange && mayClipWord(pieces));
  const shownDictionary = !contextual && !checkingRange ? dictionary : null;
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
        onTranslate={
          loadTranslation
            ? async (choice) => explainWords(choice, await lookupPieces(choice))
            : undefined
        }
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
          data={shownDictionary}
          offline={dictionaryOffline}
        />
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
        {wordAudio}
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
            item={cardItem}
            kanjiFirst
            onStudyNotes={setNotes}
            studyCache={studyCache}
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
            ? verifiedReading(token, shownDictionary ?? undefined)
            : undefined
        }
        notes={[
          JSON.stringify({
            surface: token?.text,
            surfaceReading: token?.reading,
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
