import { ReadingQuote } from "./wordStudy/ReadingQuote";
import { useStudyProgress } from "../lib/studyProgress";
import LoadingLabel from "./LoadingLabel";
import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "../lib/instances";
import { toSaviError, type SaviError } from "../lib/saviError";
import FaultNotice from "./FaultNotice";
import { useStudyTranslation } from "./wordStudy/useStudyTranslation";
import { readingAccountScope } from "../lib/readingRepository";
import { markReadingKnown, saveReadingTarget } from "../lib/readingStudy";
import { ReadingStudyCache } from "../lib/readingStudyCache";
import type { DictResponse } from "../lib/types";
import Icon from "./Icon";
import ReadingDialog from "./ReadingDialog";
import {
  type StudyProps,
  type StudyAction,
  isReadingAccount,
  type ReviewFacts,
} from "./wordStudy/model";
import { WordDetails } from "./wordStudy/WordDetails";
import "./studySheet.css";
import "../coast/phrase-study.css";
import "../reading.css";

export default function WordStudyDialog(props: StudyProps) {
  const {
    item,
    sentence,
    selection,
    onSelect,
    tokens,
    playClip,
    repository,
    onClose,
    onSaved,
    contextReady = true,
  } = props;
  // The original transcript can add earlier cues after the sheet opens.
  // Its array index locates context, but the captured cue stays the same.
  const { index, sourceIndex = index, token } = selection;
  const scope = repository?.scope ?? readingAccountScope();
  const target = JSON.stringify([
    item.episodeId,
    item.lang,
    sourceIndex,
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
  const selectionStart =
    token?.textOffset ?? (token ? sentence.text.indexOf(token.text) : -1);
  const studyCache = useMemo(
    () => repository && new ReadingStudyCache(repository),
    [repository],
  );
  const {
    input,
    translation,
    translate,
    loadTranslation,
    translationFailed,
    toggleTranslation,
    retryTranslation,
  } = useStudyTranslation(props, target, scope, studyCache);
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
                <ReadingQuote
                  lang={item.lang}
                  tokens={tokens}
                  token={token}
                  selectionStart={selectionStart}
                  onSelect={onSelect}
                />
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
                    onClick={toggleTranslation}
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
                        <button onClick={retryTranslation}>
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
            sourceIndex,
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
