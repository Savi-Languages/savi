import { saveReviewPreferences } from "../lib/reviewPreferences";
import { readingAccountScope } from "../lib/readingRepository";
import type { ReviewDirection } from "../lib/types";
import {
  WatchingReviewCard,
  secondaryButton,
} from "./review/WatchingReviewCard";
import { useWatchingReviewSession } from "./review/useWatchingReviewSession";
import { DefinitionList } from "./DefinitionRow";
import SubtitlePreferenceToggle from "./SubtitlePreferenceToggle";

import ReviewPreparationOptions from "./ReviewPreparationOptions";
import EpisodeDiscoveryPanel from "./EpisodeDiscoveryPanel";
import ChoiceGroup from "../coast/ChoiceGroup";
import "./episodeReview.css";
import ShowArtwork from "./ShowArtwork";
import "../coast/grades.css";
import LoadingLabel from "./LoadingLabel";
import PageHeader from "./PageHeader";
import { CardDisplayOptions } from "./ReviewCardDetails";

import { saveCardDisplay } from "../lib/reviewCard";
import { refreshAnkiKnowledge } from "../lib/ankiKnowledge";
import ReviewEpisodeShelf from "./ReviewEpisodeShelf";

export default function WatchingReview({
  onBack,
  initialShow,
  downloadForSession = false,
}: {
  onBack: () => void;
  initialShow?: string;
  downloadForSession?: boolean;
}) {
  const {
    lang,
    episodeSize,
    loadingSize,
    setEpisodeSize,
    items,
    show,
    setShow,
    session,
    setSession,
    error,
    setError,
    busy,
    setBusy,
    lastKnown,
    rate,
    gradeAction,
    undoGrade,
    afterCommit,
    commit,
    leaveSession,
    alive,
    setNow,
    setItems,
    shelf,
    preferences,
    practice,
    progress,
  } = useWatchingReviewSession(initialShow, downloadForSession);
  const {
    revision,
    fetchPage,
    openLegacy,
    legacyItems,
    refreshAfterAdding,
    startEpisode,
  } = shelf;
  const {
    direction,
    setDirection,
    preferencesOpen,
    setPreferencesOpen,
    subtitlePreferences,
    ankiKnowledge,
    cardDisplay,
    setCardDisplay,
  } = preferences;
  const {
    practicePanel,
    reviewCard,
    revealed,
    production,
    gradeCard,
    item,
    remaining,
    translation,
    reveal,
    knownPending,
    audioState,
    play,
    speaking,
    audioMessage,
    finishItem,
    addSelectedTargets,
  } = practice;
  const {
    sessionReviewed,
    sessionAgain,
    sessionSkipped,
    sessionKnown,
    setCompleted,
    setSessionSkipped,
  } = progress;

  const undo = gradeAction === "undo";
  const lastRating = gradeAction && (
    <button
      className={item ? "linklike self-end" : "linklike"}
      disabled={busy}
      onClick={undo ? undoGrade : () => void afterCommit(() => {})}
      aria-keyshortcuts={undo ? "ArrowLeft" : undefined}
    >
      {undo ? "Undo last rating" : "Retry last rating"}
    </button>
  );
  return (
    <div
      data-review-stage={session ? "session" : show ? "episodes" : "shows"}
      className={
        "watching-review mx-auto flex w-full min-w-0 max-w-4xl flex-col " +
        "gap-6 " +
        "px-3 py-6 sm:px-8 sm:py-8"
      }
    >
      {(!session || item) && (
        <PageHeader
          artwork={
            !session && show ? (
              <span className="due-cover" data-coast-art="">
                <ShowArtwork coast showKey={show} title={show} />
              </span>
            ) : undefined
          }
          title={session?.title ?? show ?? "Review by show"}
          subtitle={
            session && !session.title.startsWith(session.show + " ")
              ? session.show
              : undefined
          }
          backLabel={
            session
              ? "Back to episodes"
              : show
                ? "Back to shows"
                : "Back to Review"
          }
          onBack={() =>
            session ? void leaveSession() : show ? setShow(undefined) : onBack()
          }
          backDisabled={busy}
        />
      )}

      {session && item && lastRating}
      {lastKnown && (
        <div
          className={
            "flex flex-wrap items-center justify-between gap-3 rounded-xl " +
            "bg-surface-2 p-4 text-sm"
          }
        >
          <span role="status">{lastKnown.focus} marked known.</span>
          <button
            className={secondaryButton}
            disabled={busy}
            onClick={() => void rate("undo_known", lastKnown)}
          >
            Return to learning
          </button>
        </div>
      )}
      {error && (
        <div
          role="alert"
          className={
            "flex flex-col gap-3 rounded-xl border border-warning bg-surface " +
            "px-4 py-3 text-sm sm:flex-row sm:items-center sm:justify-between"
          }
        >
          <span>{error}</span>
          <button className={secondaryButton} onClick={() => setError("")}>
            Dismiss
          </button>
        </div>
      )}

      <ReviewEpisodeShelf
        size={episodeSize}
        loadingSize={loadingSize}
        onAdded={refreshAfterAdding}
        lang={lang}
        active={!session}
        show={show}
        selectShow={setShow}
        revision={revision}
        fetchPage={fetchPage}
        openLegacy={openLegacy}
        sync={async () => {
          if (legacyItems.current) await openLegacy();
        }}
        start={startEpisode}
      />
      {session && (
        <section
          ref={practicePanel}
          data-revealed={revealed}
          className={
            "scroll-mt-4 overflow-clip rounded-2xl border border-border " +
            "bg-surface shadow-sm"
          }
        >
          {item && (
            <p
              role="status"
              className="border-b border-border px-5 py-3 text-sm text-muted"
            >
              {session.setNumber > 1 && `Set ${session.setNumber} · `}
              Item {session.ids.length - remaining.length + 1} of{" "}
              {session.ids.length}
            </p>
          )}
          <div
            role="progressbar"
            aria-label="Episode progress"
            aria-valuemin={0}
            aria-valuemax={session.ids.length}
            aria-valuenow={session.ids.length - remaining.length}
            className="h-1 w-full bg-surface-2"
          >
            <div
              className="h-full bg-accent transition-all"
              style={{
                width: `${
                  (100 * (session.ids.length - remaining.length)) /
                  (session.ids.length || 1)
                }%`,
              }}
            />
          </div>
          {item ? (
            <WatchingReviewCard
              item={item}
              items={items}
              reviewCard={reviewCard}
              busy={busy}
              markingKnown={knownPending === item.id}
              rate={rate}
              production={production}
              gradeCard={gradeCard}
              answer={{ revealed, translation, reveal }}
              audio={{ audioState, audioMessage, speaking, play }}
              cardDisplay={cardDisplay}
              setCardDisplay={setCardDisplay}
              skip={() =>
                void afterCommit(() => {
                  finishItem(item.id);
                  setSessionSkipped((n) => n + 1);
                })
              }
              addSelectedTargets={addSelectedTargets}
            />
          ) : (
            <div className="due-finish">
              <div data-coast-art="" aria-hidden="true">
                <ShowArtwork
                  coast
                  showKey={session.show}
                  title={session.show}
                />
              </div>
              <h2>{session.next ? "Set complete" : "Session complete"}</h2>
              <p>
                {session.title} · {sessionReviewed}{" "}
                {sessionReviewed === 1 ? "word" : "words"} reviewed
                {sessionKnown > 0 && <> · {sessionKnown} already known</>}
                {sessionSkipped > 0 && <> · {sessionSkipped} skipped</>}
              </p>
              <DefinitionList
                items={{
                  Forgot: sessionAgain,
                  Remembered: sessionReviewed - sessionAgain,
                }}
              />
              {lastRating}
              {session.next && (
                <button
                  className="primary-btn"
                  disabled={busy}
                  onClick={async () => {
                    setBusy(true);
                    setError("");
                    try {
                      await commit();
                      const batch = await fetchPage({
                        lang,
                        all: false,
                        show: session.show,
                        episode: session.key,
                        after: session.next!,
                        limit: episodeSize,
                      });
                      if (!alive.current) return;
                      setNow(Date.now());
                      setItems(batch.items);
                      setCompleted([]);
                      setSession((old) =>
                        old
                          ? {
                              ...old,
                              next: batch.next,
                              setNumber: old.setNumber + 1,
                              ids: batch.items.map((i) => i.id),
                            }
                          : null,
                      );
                    } catch {
                      if (alive.current)
                        setError("Couldn’t load the next set.");
                    } finally {
                      if (alive.current) setBusy(false);
                    }
                  }}
                >
                  {busy ? (
                    <LoadingLabel>Opening…</LoadingLabel>
                  ) : (
                    "Continue episode"
                  )}
                </button>
              )}
              <button
                className={session.next ? "linklike" : "primary-btn"}
                disabled={busy}
                onClick={() => void leaveSession()}
              >
                Back to episodes
              </button>
            </div>
          )}
        </section>
      )}

      <details
        hidden={!!session}
        className="coast-review-preferences"
        onToggle={(event) => {
          if (event.target === event.currentTarget)
            setPreferencesOpen(event.currentTarget.open);
        }}
      >
        <summary
          className={
            "flex cursor-pointer list-none items-center justify-between " +
            "gap-4 p-5 marker:hidden"
          }
        >
          <div>
            <h2 className="font-semibold">Review preferences</h2>
            <p className="mt-1 text-sm text-muted">
              Card display and study settings
            </p>
          </div>
        </summary>
        <div className="flex flex-col gap-6 border-t border-border p-5">
          {preferencesOpen && !session && <ReviewPreparationOptions />}
          {lang === "ja" && (
            <EpisodeDiscoveryPanel
              items={items}
              onAdded={refreshAfterAdding}
              expanded={preferencesOpen}
            />
          )}
          <h3>Review mode</h3>
          <ChoiceGroup
            kind="filter"
            className="episode-review-direction"
            label="Review mode"
            value={direction}
            options={[
              { value: "comprehension", label: "Comprehension" },
              { value: "production", label: "Production" },
            ]}
            onChange={(v) => {
              const mode = v as ReviewDirection;
              setDirection(mode);
              saveReviewPreferences(readingAccountScope(), lang, { mode });
            }}
          />
          <h3>Cards per episode set</h3>
          <ChoiceGroup
            kind="filter"
            className="episode-set-sizes"
            label="Cards per episode set"
            value={loadingSize ? "" : String(episodeSize)}
            options={Array.from(new Set([5, 10, 15, 20, 24, episodeSize]))
              .sort((a, b) => a - b)
              .map((n) => ({
                value: String(n),
                label: String(n),
              }))}
            onChange={(v) => {
              const size = Number(v);
              setEpisodeSize(size);
              saveReviewPreferences(readingAccountScope(), lang, { size });
            }}
          />
          <CardDisplayOptions
            value={cardDisplay}
            onChange={(value) => {
              setCardDisplay(value);
              saveCardDisplay(value);
            }}
          />
          {subtitlePreferences.error && (
            <p role="alert">
              {subtitlePreferences.error}{" "}
              <button onClick={subtitlePreferences.reload}>Reload</button>
            </p>
          )}
          <SubtitlePreferenceToggle
            episode
            preferences={subtitlePreferences}
            setting="saviAutoAdmit"
            title="Automatically add strong AI picks"
            description={
              "Adds candidates within your daily limit; " +
              "everything else stays saved for you to choose."
            }
            disabled={busy}
          />
          <SubtitlePreferenceToggle
            episode
            preferences={subtitlePreferences}
            setting="saviSavePausedHovers"
            title="Learn from paused subtitle hovers"
            description={
              "After 1.5 seconds, AI can save useful lines from the browser " +
              "extension."
            }
            disabled={busy}
          />
          <SubtitlePreferenceToggle
            episode
            preferences={subtitlePreferences}
            setting="saviRecordedHistoryComplete"
            title="Use Anki and Soak as my complete knowledge baseline"
            description={
              "Words absent from both histories count as new " +
              "when AI evaluates a line."
            }
            disabled={busy}
          />
          <div className="rounded-xl bg-surface-2 p-4">
            <p className="text-sm font-medium">
              Anki evidence ·{" "}
              {ankiKnowledge.state === "syncing" ? (
                <LoadingLabel>refreshing…</LoadingLabel>
              ) : ankiKnowledge.lastUpdatedMs ? (
                `${ankiKnowledge.entries.toLocaleString()} entries`
              ) : (
                "not refreshed"
              )}
            </p>
            {ankiKnowledge.lastUpdatedMs && (
              <p className="mt-1 text-xs text-muted">
                Updated {new Date(ankiKnowledge.lastUpdatedMs).toLocaleString()}
              </p>
            )}
            {ankiKnowledge.note && (
              <p className="mt-2 text-xs text-muted">{ankiKnowledge.note}</p>
            )}
            {ankiKnowledge.truncated && (
              <p className="mt-2 text-xs text-muted">
                The strongest entries were kept within the snapshot limit.
              </p>
            )}
            <button
              className={`${secondaryButton} mt-3`}
              disabled={ankiKnowledge.state === "syncing"}
              onClick={() => void refreshAnkiKnowledge(lang, { force: true })}
            >
              Refresh Anki evidence
            </button>
          </div>
        </div>
      </details>
    </div>
  );
}
