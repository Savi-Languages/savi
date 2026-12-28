import { useStudyProgress } from "../lib/studyProgress";
import { speak, speechAvailable } from "../lib/speech";
import ReadingOfflineDictionary from "./ReadingOfflineDictionary";
import "./studySheet.css";
import LoadingLabel from "./LoadingLabel";
import "../coast/phrase-study.css";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { ApiError } from "../lib/api";
import { api, daemonApi } from "../lib/instances";
import { hasAnkiFileExport } from "../lib/ankiFileExport";
import { exportReadingAnki } from "../lib/readingAnkiExport";
import { readingCardAudio } from "../lib/readingCardAudio";
import { readingClip } from "../lib/readingLocalTools";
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
import { readingNote, verifiedReading } from "../lib/readerPronunciation";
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

type StudyAction =
  | "translate-word"
  | "export"
  | "save"
  | "learn"
  | "known"
  | "play"
  | "word-audio";

function isReadingAccount(scope: string) {
  try {
    return readingAccountScope() === scope;
  } catch {
    return false;
  }
}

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
  loadAudio?: () => Promise<Blob | undefined>;
  onPreferences?: (patch: Partial<ReadingPreferences>) => void;
  onMarkedKnown?: (word: string) => void;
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
  const scope = repository?.scope ?? readingAccountScope();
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
  const studyBody = useRef<HTMLDivElement>(null);
  // Switching study targets keeps the dialog open. Discard the previous
  // word's scroll position only when the new selection replaces it.
  useEffect(() => {
    const scroller = studyBody.current?.closest(".reading-dialog-body");
    if (scroller) scroller.scrollTop = 0;
  }, [target]);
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
    if (!token)
      return word.reading && /\p{Script=Han}/u.test(word.text) ? (
        <ruby>
          {word.text}
          <rt>{word.reading}</rt>
        </ruby>
      ) : (
        word.text
      );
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
  const [showTranslation, setShowTranslation] = useState<string | null>(null);
  const translate =
    showTranslation === target ||
    (showTranslation !== `${target}:hidden` &&
      !!token &&
      preferences.sentenceTranslation);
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
  const [wordTranslation, setWordTranslation] = useState<{
    target: string;
    text: string;
  }>();
  const [pending, setPending] = useState<{
    kind: StudyAction;
    target: string;
  } | null>(null);
  const busy = pending !== null;
  const action = pending?.target === target ? pending.kind : null;
  const [notice, setNotice] = useState<{
    target: string;
    result: string | SaviError;
    failed?: boolean;
  } | null>(null);
  // A range lookup can finish before the translation at the top of the
  // sheet. Both use this same request, including a saved offline result.
  const loadTranslation = useMemo(() => {
    if (!contextReady) return;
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
      if (!isReadingAccount(scope)) throw Error("Account changed.");
      if (cached) return cached;
      if (!context.replace("[SELECTED LINE]", "").trim()) {
        const legacy = await studyCache?.translation(
          input.lang,
          "en",
          input.sentence,
        );
        if (!isReadingAccount(scope)) throw Error("Account changed.");
        if (legacy) return legacy;
      }
      let text: string;
      try {
        text = await sentenceTranslation(scope, input);
      } catch (error) {
        if (!isReadingAccount(scope)) throw error;
        // Retain older device-only study material when the service is offline.
        // An online visit will refresh it using the separated subtitle context.
        const previous = await studyCache?.translation(
          input.lang,
          "en",
          key(3),
        );
        if (!isReadingAccount(scope) || !previous) throw error;
        return previous;
      }
      if (!isReadingAccount(scope)) throw Error("Account changed.");
      await studyCache
        ?.saveTranslation(input.lang, "en", cacheKey, text)
        .catch(() => false);
      if (!isReadingAccount(scope)) throw Error("Account changed.");
      return text;
    };
    return (retry = false) => {
      if (!pending || retry) pending = load();
      return pending;
    };
  }, [studyCache, input, item.episodeId, index, scope, context, contextReady]);
  useEffect(() => {
    let alive = true;
    setTranslation("");
    setTranslationFailed(false);
    if (!translate) return;
    void loadTranslation?.(retryTranslation > 0).then(
      (text) => {
        if (alive) setTranslation(text);
      },
      () => {
        if (alive && isReadingAccount(scope)) setTranslationFailed(true);
      },
    );
    return () => {
      alive = false;
    };
  }, [loadTranslation, retryTranslation, translate]);
  function saved(text: string) {
    if (current.current !== target || !isReadingAccount(scope)) return;
    setNotice({ target, result: text });
    onSaved(text);
  }
  async function run(
    action: StudyAction,
    task: () => Promise<unknown>,
    code = "save_failed",
  ) {
    if (busy) return;
    if (!isReadingAccount(scope)) {
      setNotice({
        target,
        result: "Account changed. Reopen this word.",
        failed: true,
      });
      return;
    }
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
        <p role={notice.failed ? "alert" : "status"}>{notice.result}</p>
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
  const progress = useStudyProgress(!!token || !props.onBookmark);
  const status = progress.status(reviewItem);
  const checking = progress.checking && (!!token || !props.onBookmark);
  const savedPassage = !props.onBookmark && status.saved;
  const actions = token && (
    <div className="reading-dictionary-actions">
      <button
        className="reading-primary"
        data-completed={status.learning || status.known || undefined}
        aria-busy={checking || action === "learn" || undefined}
        disabled={checking || busy || status.learning || status.known}
        onClick={() =>
          void run("learn", async () => {
            const result = await saveReadingTarget(
              isRange ? { ...reviewItem, reason: "Saved phrase" } : reviewItem,
              true,
            );
            saved(
              result.feedback === "already_known"
                ? "Already known."
                : "Added to Soak review.",
            );
          })
        }
      >
        {checking ? (
          <LoadingLabel>Checking…</LoadingLabel>
        ) : action === "learn" ? (
          <LoadingLabel>Adding…</LoadingLabel>
        ) : status.known ? (
          "Already known"
        ) : status.learning ? (
          "In review"
        ) : isRange ? (
          "Review selection"
        ) : (
          "Learn this word"
        )}
      </button>
      {!status.known && (
        <button
          aria-busy={action === "known" || undefined}
          disabled={
            checking ||
            busy ||
            (token.characterSelection && !targetFacts?.whole)
          }
          title={
            token.characterSelection && !targetFacts?.whole
              ? "Mark a complete word or phrase as known"
              : undefined
          }
          onClick={() =>
            void run("known", async () => {
              await markReadingKnown(reviewItem);
              if (current.current !== target || !isReadingAccount(scope))
                return;
              props.onMarkedKnown?.(reviewItem.focus);
              onSaved("Marked known in your Soak vocabulary.");
              if (current.current === target) onClose();
            })
          }
        >
          {action === "known" ? (
            <LoadingLabel>Marking…</LoadingLabel>
          ) : (
            "Mark as known"
          )}
        </button>
      )}
    </div>
  );
  return (
    <ReadingDialog
      heading={
        isRange
          ? "Phrase in context"
          : token
            ? "Word study"
            : "Study a sentence"
      }
      tools={
        token && (
          <div className="study-save">
            <button
              aria-busy={action === "save" || undefined}
              data-completed={status.saved || undefined}
              aria-pressed={status.saved}
              disabled={checking || busy}
              onClick={() =>
                void run("save", async () => {
                  if (status.saved) {
                    await progress.write(
                      { ...reviewItem, id: "" },
                      "remove_bookmark",
                    );
                    saved("Removed from Saved.");
                    return;
                  }
                  await saveReadingTarget(
                    isRange
                      ? { ...reviewItem, reason: "Saved phrase" }
                      : reviewItem,
                    false,
                  );
                  saved("Saved to Soak.");
                })
              }
            >
              {action === "save" ? (
                <LoadingLabel>Saving…</LoadingLabel>
              ) : status.saved ? (
                "Remove from Saved"
              ) : isRange ? (
                "Save selection"
              ) : (
                "Save word"
              )}
            </button>
          </div>
        )
      }
      title={token?.text ?? `Passage ${index + 1}`}
      onClose={onClose}
      sheet
      footer={
        (actions || feedback || !token) && (
          <>
            {feedback}
            {actions}
            {!token && (
              <button
                className="coast-sheet-done"
                aria-pressed={!!props.bookmarked || savedPassage}
                data-completed={savedPassage || undefined}
                disabled={checking || busy}
                onClick={() =>
                  void run("save", async () => {
                    if (props.onBookmark) {
                      props.onBookmark();
                    } else if (savedPassage) {
                      await progress.write(
                        { ...item, id: "" },
                        "remove_bookmark",
                      );
                    } else await saveReadingTarget(item, false);
                    saved(
                      props.bookmarked || savedPassage
                        ? "Removed from Saved."
                        : "Passage saved.",
                    );
                  })
                }
              >
                {checking ? (
                  <LoadingLabel>Checking…</LoadingLabel>
                ) : action === "save" ? (
                  <LoadingLabel>Saving…</LoadingLabel>
                ) : savedPassage ? (
                  "Remove saved passage"
                ) : props.bookmarked ? (
                  "Remove saved passage"
                ) : (
                  "Save passage"
                )}
              </button>
            )}
          </>
        )
      }
    >
      <div
        ref={studyBody}
        className="reading-dictionary"
        data-phrase={isRange || undefined}
      >
        <WordDetails
          passage={
            <div className={token ? "study-context" : "coast-sentence"}>
              {!token && <small>Passage {index + 1}</small>}
              <div className="reading-quote-card">
                <p lang={item.lang} className="reading-quote">
                  {tokens.map((word, i) =>
                    word.lemma ? (
                      <button
                        key={i}
                        className="reading-word"
                        aria-label={
                          word.text +
                          (word.reading ? ` (${word.reading})` : "") +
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
                        <span
                          aria-hidden="true"
                          className="savi-loading-mark"
                        />
                      ) : (
                        <>
                          <Icon name="play" />
                          {!token && "Replay"}
                        </>
                      )}
                    </button>
                  )}
                {contextReady && (
                  <button
                    className="coast-translate"
                    aria-pressed={translate}
                    onClick={() =>
                      setShowTranslation(
                        translate ? `${target}:hidden` : target,
                      )
                    }
                  >
                    <Icon name="globe" size={18} />
                    {translate ? "Hide translation" : "Show translation"}
                  </button>
                )}
              </div>
              {token && contextReady && (
                <button
                  aria-label="Translate selected word or phrase"
                  disabled={busy}
                  onClick={() =>
                    void run("translate-word", async () => {
                      const result = await api.translate(
                        token.text,
                        "en",
                        item.lang,
                        sentence.text,
                      );
                      if (current.current === target && isReadingAccount(scope))
                        setWordTranslation({ target, text: result.text });
                    })
                  }
                >
                  Translate selected text
                </button>
              )}
              {wordTranslation?.target === target && (
                <p>{wordTranslation.text}</p>
              )}
              {translate && (
                <section
                  className="reader-translation"
                  aria-label="Sentence translation"
                >
                  {translation ||
                    (translationFailed ? (
                      <>
                        <p>
                          Sentence translation unavailable. Check your
                          connection and retry.
                        </p>
                        <button
                          onClick={() => setRetryTranslation((n) => n + 1)}
                        >
                          Retry sentence translation
                        </button>
                      </>
                    ) : (
                      <span role="status">
                        <LoadingLabel>Translating sentence…</LoadingLabel>
                      </span>
                    ))}
                </section>
              )}
            </div>
          }
          key={JSON.stringify([
            item.episodeId,
            item.lang,
            index,
            token?.lemma,
            token?.text,
            token?.characterSelection,
          ])}
          {...props}
          input={input}
          definitions={definitions}
          reviewTarget={target}
          onReviewFacts={setFacts}
          studyCache={studyCache}
          translation={translation}
          loadTranslation={loadTranslation}
          selectionStart={selectionStart}
          exportCard={(task) =>
            void run("export", async () => saved(await task()))
          }
          exporting={busy}
          wordAudio={
            playClip &&
            token?.startMs !== undefined &&
            token.endMs !== undefined && (
              <button
                disabled={busy}
                aria-label={
                  action === "word-audio" ? "Starting word audio…" : "Play word"
                }
                title="Play word"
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
                  <Icon name="headphones" />
                )}
              </button>
            )
          }
        />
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
  loadAudio,
  playClip,
  onPreferences,
  exportCard,
  exporting,
}: StudyProps & {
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
}) {
  const { token } = selection;
  const [wantsAudio, setWantsAudio] = useState(true);
  const cardAudio = readingCardAudio(sentence, token, preferences.cardType);
  const availableAudio = playClip && loadAudio ? cardAudio : undefined;
  const cardItem = cardEpisodeId ? { ...item, episodeId: cardEpisodeId } : item;
  const isJapanese = matchesLanguage(item.lang, "ja");

  const interacted = useRef(false);
  const [dictionarySaved, setDictionarySaved] = useState(false);
  const [dictionaryOffline, setDictionaryOffline] = useState(false);
  const [dictionaryCopyBusy, setDictionaryCopyBusy] = useState(false);
  const [dictionaryCopyError, setDictionaryCopyError] = useState("");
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
  const voiceRequest = useRef(0);
  const [voiceError, setVoiceError] = useState(false);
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
        const stored = await studyCache?.dictionary(item.lang, word);
        const cached = stored ?? definitions.get(word);
        if (!alive) return;
        if (cached) {
          definitions.set(word, cached);
          setDictionary(cached);
          setDictionarySaved(!!stored);
        }
        if (
          isJapanese &&
          token.textOffset !== undefined &&
          !token.exactLookup
        ) {
          const match = await offlineReadingDictionary
            .longest(sentence.text.slice(token.textOffset))
            .catch(() => null);
          if (!alive || (repository && !isReadingAccount(repository.scope)))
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
        if (!alive || (repository && !isReadingAccount(repository.scope)))
          return;
        // Finish the device write before presenting a newly fetched result.
        // A navigation immediately after reading it can then reopen it offline.
        const saved = await studyCache
          ?.saveDictionary(item.lang, word, result)
          .catch(() => false);
        if (!alive || (repository && !isReadingAccount(repository.scope)))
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
  async function updateDictionaryCopy() {
    if (!studyCache || !dictionary || dictionaryCopyBusy) return;
    setDictionaryCopyBusy(true);
    setDictionaryCopyError("");
    try {
      if (dictionarySaved) {
        await studyCache.removeDictionary(item.lang, word);
        setDictionarySaved(false);
      } else if (await studyCache.saveDictionary(item.lang, word, dictionary)) {
        setDictionarySaved(true);
      } else {
        setDictionaryCopyError("Couldn’t save this definition offline.");
      }
    } catch {
      setDictionaryCopyError("Couldn’t change the saved definition.");
    } finally {
      setDictionaryCopyBusy(false);
    }
  }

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
  const studyReading =
    token?.reading ||
    (token?.characterSelection === "range" && entry?.readings.length === 1
      ? entry.readings[0]
      : undefined);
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
      {token && (
        <div className="study-entry">
          <strong lang={item.lang}>{token.text}</strong>
          <span lang={item.lang}>{studyReading}</span>
          {wordAudio ||
            (speechAvailable() && (
              <button
                type="button"
                aria-label="Hear pronunciation"
                onClick={() => {
                  const request = ++voiceRequest.current;
                  let heard = false;
                  setVoiceError(false);
                  speak(studyReading || token.text, item.lang, {
                    onStart: () => {
                      heard = true;
                    },
                    onDone: () => {
                      if (!heard && request === voiceRequest.current)
                        setVoiceError(true);
                    },
                  });
                }}
              >
                <Icon name="volume" size={20} />
              </button>
            ))}
          {voiceError && (
            <small role="status">No voice available for this word.</small>
          )}
        </div>
      )}
      {token &&
        item.lang.startsWith("ja") &&
        readingNote(
          token.text,
          verifiedReading(token, shownDictionary ?? undefined),
        ) && (
          <p className="reading-small">
            {readingNote(
              token.text,
              verifiedReading(token, shownDictionary ?? undefined),
            )}
          </p>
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
          <button onClick={() => setLookupRevision((n) => n + 1)}>
            Retry dictionary
          </button>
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
              <button
                disabled={dictionaryCopyBusy}
                onClick={() => void updateDictionaryCopy()}
              >
                {dictionarySaved ? "Remove saved copy" : "Save offline"}
              </button>
            )}
            {dictionaryCopyError && <p role="alert">{dictionaryCopyError}</p>}
          </section>
        </details>
      )}
      {token && isJapanese && (
        <OfflineKanjiDetails
          term={/\p{Script=Han}/u.test(token.text) ? token.text : word}
          mnemonics
        />
      )}
      {passage}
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
            key={`details:${reviewTarget}`}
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
      {repository && token && preferences.showAnkiExport && (
        <details className="reading-study-disclosure reading-export-bottom">
          <summary>Export to Anki</summary>
          <div className="reading-anki-fields">
            <label>
              Card front
              <select
                value={preferences.cardType}
                onChange={(event) =>
                  onPreferences?.({
                    cardType: event.target.value as "word" | "sentence",
                  })
                }
              >
                <option value="sentence">Sentence</option>
                <option value="word">Word</option>
              </select>
            </label>
            <label>
              Anki deck
              <input
                value={preferences.ankiDeck}
                maxLength={200}
                onChange={(event) =>
                  onPreferences?.({ ankiDeck: event.target.value })
                }
              />
            </label>
          </div>
          <label className="reading-inline-label">
            <input
              type="checkbox"
              checked={!!availableAudio && wantsAudio}
              disabled={!availableAudio}
              onChange={(event) => setWantsAudio(event.target.checked)}
            />
            <span>
              Original {cardAudio?.kind ?? "sentence"} audio on the back
            </span>
          </label>
          {preferences.cardType === "word" &&
            cardAudio?.kind === "sentence" && (
              <p>
                Word timing is unavailable. The audio option uses the original
                sentence.
              </p>
            )}
          <button
            disabled={
              exporting || (!daemonApi.hasBaseUrl && !hasAnkiFileExport())
            }
            onClick={() =>
              exportCard(async () => {
                let audioBase64: string | undefined;
                if (wantsAudio && availableAudio) {
                  const blob = await loadAudio?.();
                  if (!blob)
                    throw Error(
                      "Choose this audiobook on the current device first.",
                    );
                  if (!isReadingAccount(repository.scope))
                    throw Error("Account changed. Reopen this word.");
                  audioBase64 = await readingClip(
                    blob,
                    availableAudio.startMs,
                    availableAudio.endMs,
                  );
                }
                return exportReadingAnki({
                  repository,
                  item: cardItem,
                  deck: preferences.ankiDeck,
                  cardType: preferences.cardType,
                  audioBase64,
                  reading: token.reading,
                  dictionary: shownDictionary ?? null,
                  sourceTitle: item.episodeTitle || "Reading",
                });
              })
            }
          >
            {hasAnkiFileExport()
              ? "Create Anki deck file"
              : "Export card to Anki"}
          </button>
          {hasAnkiFileExport() && (
            <p>Open the deck file in Anki to import the card.</p>
          )}
          {!daemonApi.hasBaseUrl && !hasAnkiFileExport() && (
            <p>Open Soak on your computer to export to AnkiConnect.</p>
          )}
        </details>
      )}
      <ReaderQuestions
        key={`selection:${reviewTarget}`}
        sentenceOnly={!token}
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
