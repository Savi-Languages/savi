import { useEffect, useMemo, useState } from "react";
import { hasAnkiFileExport } from "../lib/ankiFileExport";
import { api, daemonApi } from "../lib/instances";
import { offlineReadingDictionary } from "../lib/offlineReadingDictionary";
import { partOfSpeechLabel } from "../lib/partOfSpeech";
import type { ReadingSentence } from "../lib/reading";
import { exportReadingAnki } from "../lib/readingAnkiExport";
import { readingCardAudio } from "../lib/readingCardAudio";
import { readingExpression } from "../lib/readingExpression";
import { readingAnkiAudio } from "../lib/readingLocalTools";
import type { ReadingPreferences } from "../lib/readingPreferences";
import {
  readingAccountScope,
  type ReadingRepository,
} from "../lib/readingRepository";
import {
  markReadingKnown,
  readingStudyApi,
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
  loadAudio,
  audioUrl,
  selection,
  onSelect,
  tokens,
  bookmarked,
  onBookmark,
  playClip,
  repository,
  preferences,
  showEnglishSubtitle,
  onPreferences,
  onClose,
  onSaved,
}: {
  repository?: ReadingRepository;
  preferences: ReadingPreferences;
  showEnglishSubtitle: boolean;
  onPreferences: (patch: Partial<ReadingPreferences>) => void;
  item: WatchReviewItem;
  cardEpisodeId?: string;
  sentence: ReadingSentence;
  loadAudio: () => Promise<Blob | undefined>;
  audioUrl?: string;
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
  const cardAudio = readingCardAudio(sentence, token, preferences.cardType);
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
  const [includeAudio, setIncludeAudio] = useState(true);
  const canIncludeAudio = !!playClip && !!cardAudio;
  const studyCache = useMemo(
    () => repository && new ReadingStudyCache(repository),
    [repository],
  );
  const [dictionarySaved, setDictionarySaved] = useState(false);
  const [dictionaryOffline, setDictionaryOffline] = useState(false);
  const [translationSaved, setTranslationSaved] = useState(false);
  const [showTranslation, setShowTranslation] = useState(true);
  const [error, setError] = useState(""),
    [success, setSuccess] = useState(""),
    [dictionaryError, setDictionaryError] = useState(""),
    [lookupRevision, setLookupRevision] = useState(0),
    [busy, setBusy] = useState(false),
    [translation, setTranslation] = useState(""),
    [phraseTranslation, setPhraseTranslation] = useState(""),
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
        const cached = await studyCache?.dictionary(item.lang, word);
        if (!alive) return;
        if (cached) {
          setDictionary(cached);
          setDictionarySaved(true);
          if (!lookupRevision) return;
        }
        const offline = await offlineReadingDictionary
          .lookup(item.lang, word)
          .catch(() => null);
        if (!alive) return;
        if (offline?.entries.length) {
          setDictionary(offline);
          setDictionaryOffline(true);
          if (!lookupRevision) return;
        }
        const result = await readingStudyApi().getDict(item.lang, word);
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
    setPhraseTranslation("");
    setTranslationSaved(false);
    setShowTranslation(showEnglishSubtitle);
    void Promise.resolve(
      studyCache?.translation(item.lang, "en", sentence.text),
    )
      .then(async (saved) => {
        if (alive && saved) {
          setTranslation(saved);
          setTranslationSaved(true);
          return;
        }
        if (!alive || !showEnglishSubtitle) return;
        const result = await api.translate(sentence.text, "en", item.lang);
        if (!alive || !result.text.trim()) return;
        const persisted = await studyCache?.saveTranslation(
          item.lang,
          "en",
          sentence.text,
          result.text,
        );
        if (alive) {
          setTranslation(result.text);
          setTranslationSaved(!!persisted);
        }
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [studyCache, item.lang, sentence.text, showEnglishSubtitle]);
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
        />
        {!!item.context?.length && (
          <details className="reading-dialog-bottom">
            <summary>Preceding context</summary>
            {(item.context ?? []).map((s, i) => (
              <p key={i} lang={item.lang}>
                {s}
              </p>
            ))}
          </details>
        )}
        {translation && showTranslation && (
          <section
            className="reading-translation"
            aria-label="Sentence translation"
          >
            <p lang="en">{translation}</p>
            <p className="reading-small">
              {translationSaved
                ? "Translation saved on this device"
                : "Translation available for this session"}
            </p>
          </section>
        )}
        {phraseTranslation && (
          <section
            className="reading-translation"
            aria-label="Selected text translation"
          >
            <p lang="en">{phraseTranslation}</p>
          </section>
        )}
        {dictionaryError && (
          <p role="alert" className="reading-error">
            {dictionarySaved || dictionaryOffline
              ? "Could not refresh. Your saved definition is still available."
              : "Dictionary unavailable."}{" "}
            {dictionaryError}{" "}
            <button onClick={() => setLookupRevision((n) => n + 1)}>
              Retry dictionary
            </button>
          </p>
        )}
        {token && !dictionary && !dictionaryError && (
          <p role="status">Looking up word…</p>
        )}
        {dictionary?.entries.length === 0 && (
          <p className="reading-small">
            No dictionary entry found for this word.
          </p>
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
        {dictionarySaved && (
          <div className="reading-cache-status reading-small">
            <span>Definition saved for offline use</span>
            <button
              disabled={busy}
              onClick={() => setLookupRevision((n) => n + 1)}
            >
              Refresh definition
            </button>
          </div>
        )}
        {dictionaryOffline && (
          <p className="reading-small" role="status">
            From your offline Japanese dictionary · JMdict / EDRDG
          </p>
        )}
        {dictionary?.metadata && (
          <div className="reading-dictionary-metadata reading-small">
            {dictionary.metadata.common && <p>Common word · JMdict</p>}
            {dictionary.metadata.frequencyBand && (
              <p>
                Newspaper frequency band:{" "}
                {dictionary.metadata.frequencyBand.min.toLocaleString()}–
                {dictionary.metadata.frequencyBand.max.toLocaleString()} ·
                JMdict
              </p>
            )}
            {dictionary.metadata.kanjiLevels.length > 0 && (
              <p>
                Unofficial kanji JLPT:{" "}
                {dictionary.metadata.kanjiLevels
                  .map((k) => `${k.kanji} N${k.level}`)
                  .join(" · ")}
              </p>
            )}
          </div>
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
          <button
            disabled={busy}
            onClick={() =>
              void run(async () => {
                const result = await api.translate(
                  token?.text ?? sentence.text,
                  "en",
                  item.lang,
                  sentence.text,
                );
                if (!result.text.trim())
                  throw Error("No translation returned. Try again.");
                if (token) setPhraseTranslation(result.text);
                else {
                  const saved = await studyCache?.saveTranslation(
                    item.lang,
                    "en",
                    sentence.text,
                    result.text,
                  );
                  setTranslation(result.text);
                  setTranslationSaved(!!saved);
                  setShowTranslation(true);
                }
              })
            }
          >
            {(token ? phraseTranslation : translation)
              ? "Update translation"
              : token
                ? "Translate selected word or phrase"
                : "Translate sentence"}
          </button>
          {translation && (
            <button onClick={() => setShowTranslation((show) => !show)}>
              {showTranslation ? "Hide translation" : "Show translation"}
            </button>
          )}
        </div>
        {token && (
          <>
            <details
              className={
                "reading-study-disclosure reading-dialog-bottom " +
                "reading-export-bottom"
              }
            >
              <summary>Export to Anki</summary>
              <div className="reading-anki-fields">
                <label>
                  Card front
                  <select
                    aria-label="Card front"
                    value={preferences.cardType}
                    onChange={(e) =>
                      onPreferences({
                        cardType: e.target.value as "word" | "sentence",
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
                    onChange={(e) =>
                      onPreferences({ ankiDeck: e.target.value })
                    }
                    maxLength={200}
                  />
                </label>
              </div>
              <label className="reading-inline-label">
                <input
                  type="checkbox"
                  checked={includeAudio && canIncludeAudio}
                  disabled={!canIncludeAudio}
                  onChange={(e) => setIncludeAudio(e.target.checked)}
                />
                <span>
                  Original {cardAudio?.kind ?? "sentence"} audio on the back
                </span>
              </label>
              {preferences.cardType === "word" &&
                cardAudio?.kind === "sentence" && (
                  <p className="reading-small">
                    Word timing is unavailable. The audio option uses the
                    original sentence.
                  </p>
                )}
              <button
                disabled={
                  busy ||
                  !repository ||
                  (!daemonApi.hasBaseUrl && !hasAnkiFileExport())
                }
                onClick={() =>
                  void run(async () => {
                    if (!repository) return;
                    let clip: string | undefined;
                    if (includeAudio && canIncludeAudio) {
                      clip = await readingAnkiAudio(
                        audioUrl,
                        loadAudio,
                        cardAudio.startMs,
                        cardAudio.endMs,
                      );
                    }
                    const message = await exportReadingAnki({
                      repository,
                      item,
                      deck: preferences.ankiDeck,
                      cardType: preferences.cardType,
                      audioBase64: clip,
                      reading: token.reading,
                      dictionary,
                      sourceTitle: item.episodeTitle,
                    });
                    setSuccess(message);
                    onSaved(message);
                  })
                }
              >
                {hasAnkiFileExport()
                  ? "Create Anki deck file"
                  : "Export card to Anki"}
              </button>
              {hasAnkiFileExport() && (
                <p>
                  Save or open the deck file in Anki. Importing it adds a new
                  card without a review history.
                </p>
              )}
              {!daemonApi.hasBaseUrl && !hasAnkiFileExport() && (
                <p>Open Savi on your computer to export to AnkiConnect.</p>
              )}
            </details>
            <ReviewCardDetails
              item={cardItem}
              kanjiFirst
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
          </>
        )}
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
