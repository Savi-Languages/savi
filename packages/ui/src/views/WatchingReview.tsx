import { useEffect, useMemo, useRef, useState } from "react";
import { useAppLang } from "../lib/appLang";
import {
  refreshAnkiKnowledge,
  useAnkiKnowledgeStatus,
} from "../lib/ankiKnowledge";
import { api } from "../lib/instances";
import {
  dueWatchItems,
  reviewAudio,
  watchReviewRequest,
  type WatchReviewItem,
} from "../lib/watchReview";

export default function WatchingReview({ onBack }: { onBack: () => void }) {
  const lang = useAppLang();
  const ankiKnowledge = useAnkiKnowledgeStatus();
  const [items, setItems] = useState<WatchReviewItem[]>([]);
  const [decisions, setDecisions] = useState<
    Array<{
      id: string;
      lang: string;
      status: string;
      lineText: string;
      reason: string;
      model?: string;
      checkedAtMs: number;
    }>
  >([]);
  const [autoAdmit, setAutoAdmit] = useState(false);
  const [recordedHistoryComplete, setRecordedHistoryComplete] = useState(false);
  const [hoverEnabled, setHoverEnabled] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [revealed, setRevealed] = useState(false);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  busyRef.current = busy;
  const reviewLoadInFlight = useRef(false);
  const [filter, setFilter] = useState("all");
  const [dailyLimit, setDailyLimit] = useState(3);
  const [sessionEnd, setSessionEnd] = useState<number | null>(null);
  const [sessionStopped, setSessionStopped] = useState(false);
  const [sessionReviewed, setSessionReviewed] = useState(0);
  const [sessionAgain, setSessionAgain] = useState(0);
  const [audioState, setAudioState] = useState<"idle" | "loading" | "playing">("idle");
  const audioRevoke = useRef<(() => void) | undefined>(undefined);
  const pendingAction = useRef<{
    item: string;
    rating: string;
    id: string;
  } | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const reviewCard = useRef<HTMLElement | null>(null);
  const practicePanel = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (selected) {
      reviewCard.current?.scrollIntoView({ block: "start" });
      reviewCard.current?.focus({ preventScroll: true });
    }
  }, [selected]);
  const [translation, setTranslation] = useState("");
  const [audioMessage, setAudioMessage] = useState("");
  const requestGeneration = useRef(0);
  const playGeneration = useRef(0);
  const [, setClock] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => {
      setClock(Date.now());
    }, 1000);
    return () => clearInterval(timer);
  }, []);
  const player = useRef<HTMLAudioElement | null>(null);
  const alive = useRef(true);
  const load = async (background = false) => {
    if (reviewLoadInFlight.current || (background && busyRef.current)) return;
    reviewLoadInFlight.current = true;
    if (!background) setLoading(true);
    try {
      const reviewPromise = watchReviewRequest<{
        items: WatchReviewItem[];
        savePausedHovers: boolean;
        aiDecisions?: typeof decisions;
      }>();
      const [reviewResult, settingsResult] = await Promise.allSettled([
        reviewPromise,
        background ? Promise.resolve(null) : api.getSettings(),
      ]);
      if (reviewResult.status === "rejected") throw reviewResult.reason;
      const r = reviewResult.value;
      if (alive.current) {
        setItems(r.items);
        setDecisions(r.aiDecisions ?? []);
        setHoverEnabled(r.savePausedHovers);
        if (!background && settingsResult.status === "fulfilled") {
          const settings = settingsResult.value;
          if (settings && alive.current) {
            setDailyLimit(
              Number(settings.settings.saviDailyAdmissions?.value ?? 3),
            );
            setAutoAdmit(settings.settings.saviAutoAdmit?.value === true);
            setRecordedHistoryComplete(
              settings.settings.saviRecordedHistoryComplete?.value === true,
            );
          }
        } else if (!background && settingsResult.status === "rejected") {
          setError(
            "Review preferences could not be refreshed. Your practice queue is still available.",
          );
          return;
        }
        setError("");
      }
    } catch (e) {
      if (alive.current && !background) setError(String(e));
    } finally {
      reviewLoadInFlight.current = false;
      if (alive.current && !background) setLoading(false);
    }
  };
  useEffect(() => {
    alive.current = true;
    void load();
    return () => {
      alive.current = false;
      requestGeneration.current++;
      player.current?.pause();
      audioRevoke.current?.();
    };
  }, []);
  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState !== "hidden") void load(true);
    };
    const timer = window.setInterval(refresh, 15_000);
    const onVisible = () => {
      if (document.visibilityState === "visible") refresh();
    };
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [lang]);
  const due = dueWatchItems(items, lang);
  useEffect(() => {
    if (selected && !items.some((candidate) => candidate.id === selected)) {
      setSelected(null);
    }
  }, [items, selected]);
  const sessionExpired = sessionEnd !== null && Date.now() >= sessionEnd;
  // The timer is a stopping cue, not a deadline that takes away the answer.
  const sessionDone = sessionStopped || (sessionEnd !== null && !loading && due.length === 0 && !selected);
  const item = selected
    ? items.find((i) => i.id === selected)
    : sessionDone
      ? undefined
      : due[0];
  useEffect(() => {
    requestGeneration.current++;
    playGeneration.current++;
    setRevealed(false);
    setTranslation("");
    setAudioMessage("");
    setAudioState("idle");
    player.current?.pause();
    if (item && sessionEnd !== null) {
      practicePanel.current?.scrollIntoView({ block: "start" });
      reviewCard.current?.focus({ preventScroll: true });
    }
  }, [item?.id, sessionEnd]);
  async function play() {
    if (!item) return;
    if (audioState === "playing") {
      player.current?.pause();
      return;
    }
    const generation = ++playGeneration.current;
    setAudioMessage("");
    setAudioState("loading");
    try {
      const clip = await reviewAudio(item);
      if (!alive.current || generation !== playGeneration.current) {
        clip?.revoke?.();
        return;
      }
      if (!clip) {
        setAudioState("idle");
        setAudioMessage(
          "This line has no saved audio on this device. You can still review its text.",
        );
        return;
      }
      player.current?.pause();
      audioRevoke.current?.();
      audioRevoke.current = clip.revoke;
      const audio = new Audio(clip.url);
      player.current = audio;
      const active = () => alive.current && generation === playGeneration.current;
      audio.addEventListener("playing", () => { if (active()) setAudioState("playing"); });
      audio.addEventListener("pause", () => { if (active()) setAudioState("idle"); });
      audio.addEventListener("ended", () => { if (active()) setAudioState("idle"); });
      audio.addEventListener(
        "loadedmetadata",
        () => {
          if (!alive.current || generation !== playGeneration.current) return;
          setAudioMessage(
            `Episode line at ${Math.floor(clip.startMs / 60000)}:${String(Math.floor(clip.startMs / 1000) % 60).padStart(2, "0")}.`,
          );
          audio.currentTime = clip.startMs / 1000;
          void audio
            .play()
            .catch(() => {
              if (!active()) return;
              setAudioState("idle");
              setAudioMessage("Audio could not play. Try Play episode audio again.");
            });
        },
        { once: true },
      );
      audio.addEventListener("timeupdate", () => {
        if (audio.currentTime >= clip.endMs / 1000) audio.pause();
      });
      audio.addEventListener("error", () => {
        if (!active()) return;
        setAudioState("idle");
        setAudioMessage("Audio is unavailable. Your review item is saved.");
      });
      audio.load();
    } catch {
      if (!alive.current || generation !== playGeneration.current) return;
      setAudioState("idle");
      setAudioMessage("Audio is unavailable. Your review item is saved.");
    }
  }
  async function rate(rating: string) {
    if (!item || busy) return;
    setBusy(true);
    setError("");
    try {
      if (
        pendingAction.current?.item !== item.id ||
        pendingAction.current.rating !== rating
      )
        pendingAction.current = {
          item: item.id,
          rating,
          id: crypto.randomUUID(),
        };
      const updated = await watchReviewRequest<WatchReviewItem>(
        `/${encodeURIComponent(item.id)}`,
        "PUT",
        { rating, actionId: pendingAction.current.id },
      );
      pendingAction.current = null;
      setItems((old) =>
        old.some((i) => i.id === updated.id)
          ? old.map((i) => (i.id === updated.id ? updated : i))
          : [...old, updated],
      );
      if (["again", "hard", "good", "easy"].includes(rating)) {
        setSelected(null);
        if (sessionEnd !== null && !sessionStopped) {
          setSessionReviewed((count) => count + 1);
          if (rating === "again") setSessionAgain((count) => count + 1);
          if (Date.now() >= sessionEnd) setSessionStopped(true);
        }
      }
      else setSelected(updated.id);
      setRevealed(false);
      player.current?.pause();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  async function reveal() {
    if (!item) return;
    const generation = requestGeneration.current;
    setRevealed(true);
    if (item.meaning || translation) return;
    setBusy(true);
    try {
      const r = await api.translate(item.lineText, "en", item.lang);
      if (alive.current && generation === requestGeneration.current)
        setTranslation(r.text);
    } catch {
      if (alive.current && generation === requestGeneration.current)
        setTranslation(
          "Translation unavailable. Replay the line and explain it in your own words; you can revisit it later.",
        );
    } finally {
      setBusy(false);
    }
  }
  async function toggleHover() {
    setBusy(true);
    try {
      const r = await api.putSetting(
        "saviSavePausedHovers",
        !hoverEnabled,
        Date.now(),
      );
      setHoverEnabled(r.value === true);
      setError("");
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  const sessionSeconds =
    sessionEnd === null || sessionDone
      ? 0
      : Math.max(0, Math.ceil((sessionEnd - Date.now()) / 1000));
  const filteredItems = items.filter(
    (candidate) =>
      candidate.lang === lang &&
      (filter === "all" ||
        (filter === "archived"
          ? candidate.dismissed
          : !candidate.dismissed &&
            (candidate.state ?? "scheduled") === filter)),
  );
  const groupedItems = useMemo(() => {
    const shows = new Map<
      string,
      Map<string, { title: string; items: WatchReviewItem[] }>
    >();
    for (const candidate of filteredItems) {
      const show = candidate.show || "Other watching";
      const episodeKey = candidate.episodeId || candidate.episodeTitle;
      if (!shows.has(show)) shows.set(show, new Map());
      const episodes = shows.get(show)!;
      if (!episodes.has(episodeKey)) {
        episodes.set(episodeKey, {
          title: candidate.episodeTitle || "Saved moments",
          items: [],
        });
      }
      episodes.get(episodeKey)!.items.push(candidate);
    }
    return [...shows.entries()]
      .map(([show, episodes]) => ({
        show,
        episodes: [...episodes.entries()]
          .map(([id, episode]) => ({ id, ...episode }))
          .sort((left, right) =>
            left.title.localeCompare(right.title, undefined, {
              numeric: true,
              sensitivity: "base",
            }),
          ),
      }))
      .sort((left, right) =>
        left.show.localeCompare(right.show, undefined, {
          numeric: true,
          sensitivity: "base",
        }),
      );
  }, [filteredItems]);
  const statusLabel = (candidate: WatchReviewItem) => {
    if (candidate.dismissed) return "Archived";
    if (candidate.state === "candidate") return "Saved";
    if (candidate.state === "bookmark") return "Bookmark";
    return candidate.dueAtMs <= Date.now() ? "Ready" : "Reviewing";
  };
  const secondaryButton =
    "rounded-xl border border-border bg-surface-2 px-4 py-2.5 text-sm font-medium text-text transition-colors hover:border-accent disabled:opacity-50";
  const primaryButton =
    "rounded-xl bg-accent px-5 py-3 font-semibold text-accent-ink transition-opacity hover:opacity-90 disabled:opacity-50";
  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-6 px-4 py-6 sm:px-8 sm:py-8">
      <header className="flex flex-col gap-4">
        <button
          className="self-start text-sm font-medium text-muted hover:text-text"
          onClick={onBack}
        >
          ← Review
        </button>
        <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <h1 className="text-3xl font-semibold tracking-tight">
              From your watching
            </h1>
            <p className="mt-2 text-muted">
              Listen to a moment, recall it, then check your understanding.
            </p>
          </div>
          <div className="flex items-center gap-2 self-start rounded-full border border-border bg-surface px-4 py-2 text-sm">
            <span className="h-2 w-2 rounded-full bg-accent" />
            <strong>{due.length}</strong>
            <span className="text-muted">ready now</span>
          </div>
        </div>
      </header>

      {error && (
        <div
          role="alert"
          className="flex flex-col gap-3 rounded-xl border border-warning bg-surface px-4 py-3 text-sm sm:flex-row sm:items-center sm:justify-between"
        >
          <span>{error}</span>
          <button className={secondaryButton} onClick={() => void load()}>
            Try again
          </button>
        </div>
      )}

      <section ref={practicePanel} className="scroll-mt-4 overflow-hidden rounded-2xl border border-border bg-surface shadow-sm">
        <div className="flex flex-col gap-3 border-b border-border bg-surface-2 px-5 py-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-3">
            <span className="text-sm font-semibold">Today’s practice</span>
            {sessionEnd !== null && (
              <span className="text-sm text-muted" role="status">{sessionReviewed} reviewed</span>
            )}
            {sessionEnd !== null && !sessionDone && (
              <span className="rounded-full bg-accent-dim px-3 py-1 text-xs font-semibold text-accent">
                {Math.floor(sessionSeconds / 60)}:{String(sessionSeconds % 60).padStart(2, "0")}
              </span>
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            {sessionEnd === null || sessionDone ? (
              <button
                className={secondaryButton}
                disabled={loading || busy || due.length === 0}
                onClick={() => {
                  setSessionEnd(Date.now() + 180000);
                  setSessionStopped(false);
                  setSessionReviewed(0);
                  setSessionAgain(0);
                  setSelected(null);
                }}
              >
                Start 3-minute session
              </button>
            ) : (
              <button
                className={secondaryButton}
                disabled={busy}
                onClick={() => { setSelected(null); setSessionStopped(true); }}
              >
                Finish session
              </button>
            )}
          </div>
        </div>
        {sessionExpired && !sessionDone && (
          <p role="status" className="border-b border-border bg-accent-dim px-5 py-3 text-sm text-accent">
            Three minutes are up. Finish this moment, or end the session now.
          </p>
        )}

        {loading ? (
          <div className="p-8 text-center text-muted">Loading your next moment…</div>
        ) : item ? (
          <article
            key={item.id}
            ref={reviewCard}
            tabIndex={-1}
            className="flex scroll-mt-4 flex-col gap-4 p-5 outline-none sm:p-6"
          >
            <div className="flex flex-wrap items-center gap-2 text-xs font-medium">
              <span className="rounded-full bg-accent-dim px-3 py-1 text-accent">
                {item.kind === "hover"
                  ? "Paused moment"
                  : item.kind === "refresh"
                    ? "Brush up"
                    : "Pick up"}
              </span>
              <span className="text-muted">{item.show || "Your watching"}</span>
              {item.episodeTitle && (
                <>
                  <span aria-hidden="true" className="text-muted">·</span>
                  <span className="text-muted">{item.episodeTitle}</span>
                </>
              )}
            </div>

            <div className="flex flex-col gap-2">
              <h2 className="text-2xl font-semibold leading-snug sm:text-3xl">
                {item.learningKind === "listening" && !revealed
                  ? "What did you hear?"
                  : item.focus || "What does this line mean?"}
              </h2>
            </div>

            <button className={`${primaryButton} w-full sm:w-fit`} disabled={audioState === "loading"} onClick={() => void play()}>
              {audioState === "loading" ? "Loading audio…" : audioState === "playing" ? "Pause audio" : "▶ Play episode audio"}
            </button>
            {audioMessage && (
              <p role="status" className="text-sm text-muted">{audioMessage}</p>
            )}

            {!revealed ? (
              <div className="flex flex-col gap-3 border-t border-border pt-4">
                <p className="text-sm text-muted">
                  Say the meaning to yourself before checking the answer.
                </p>
                <button
                  className={`${secondaryButton} w-full py-3.5 text-base`}
                  disabled={busy}
                  onClick={() => void reveal()}
                >
                  Show answer
                </button>
              </div>
            ) : (
              <div className="flex flex-col gap-4 border-t border-border pt-4">
                <div className="rounded-xl bg-surface-2 p-4">
                  <p lang={item.lang} className="text-2xl font-medium leading-relaxed">
                    {item.lineText}
                  </p>
                  <p className="mt-3 leading-relaxed text-muted">
                    {item.meaning || translation || (busy ? "Translating…" : "")}
                  </p>
                  {!item.meaning && translation && (
                    <p className="mt-3 text-xs text-muted">
                      Machine translation — use the scene to confirm the nuance.
                    </p>
                  )}
                </div>
                {(item.state ?? "scheduled") === "scheduled" && !item.dismissed && (
                  <div className="grid gap-3 sm:grid-cols-2">
                    <button
                      className={secondaryButton}
                      disabled={busy}
                      onClick={() => void rate("again")}
                    >
                      Review again soon
                      <span className="mt-1 block text-xs font-normal text-muted">About 10 minutes</span>
                    </button>
                    <button
                      className={primaryButton}
                      disabled={busy}
                      onClick={() => void rate("good")}
                    >
                      I remembered it
                      <span className="mt-1 block text-xs font-normal opacity-80">Savi chooses the next interval</span>
                    </button>
                  </div>
                )}
                {(item.state ?? "scheduled") !== "scheduled" && !item.dismissed && (
                  <button
                    className={`${primaryButton} w-full`}
                    disabled={busy}
                    onClick={() => void rate("admit")}
                  >
                    Add this moment to review
                  </button>
                )}
                {item.reason && (
                  <details className="text-sm">
                    <summary className="cursor-pointer font-medium text-muted hover:text-text">
                      Why Savi picked this
                    </summary>
                    <p className="mt-3 leading-relaxed text-muted">{item.reason}</p>
                  </details>
                )}
              </div>
            )}

            <details className="border-t border-border pt-5">
              <summary className="cursor-pointer text-sm font-medium text-muted hover:text-text">
                More options
              </summary>
              <div className="mt-4 flex flex-col gap-4">
                <div className="flex flex-wrap gap-2">
                  {item.state !== "bookmark" && (
                    <button className={secondaryButton} disabled={busy} onClick={() => void rate("bookmark")}>
                      Save as bookmark
                    </button>
                  )}
                  <button className={secondaryButton} disabled={busy} onClick={() => void rate("listening")}>
                    I knew it, but missed the sound
                  </button>
                  <button className={secondaryButton} disabled={busy} onClick={() => void rate("already_known")}>
                    I already know this
                  </button>
                  <button className={secondaryButton} disabled={busy} onClick={() => void rate("interesting")}>
                    Interesting, not for study
                  </button>
                  <button className={secondaryButton} disabled={busy} onClick={() => void rate("too_hard")}>
                    Too hard for now
                  </button>
                  <button className={secondaryButton} disabled={busy} onClick={() => void rate(item.dismissed ? "restore" : "dismiss")}>
                    {item.dismissed ? "Restore item" : "Archive item"}
                  </button>
                </div>
                {item.feedback && (
                  <p className="text-sm text-muted">
                    Your last choice: {item.feedback.replace(/_/g, " ")}
                  </p>
                )}
                {item.context?.length ? (
                  <details className="rounded-xl border border-border p-4">
                    <summary className="cursor-pointer font-medium">Scene context</summary>
                    <div className="mt-3 flex flex-col gap-2 text-muted">
                      {item.context.map((line, index) => (
                        <p key={index} lang={lang}>{line}</p>
                      ))}
                    </div>
                  </details>
                ) : null}
              </div>
            </details>
          </article>
        ) : (
          <div className="flex flex-col items-center gap-3 p-10 text-center">
            <div className="flex h-12 w-12 items-center justify-center rounded-full bg-accent-dim text-xl text-accent">✓</div>
            <h2 className="text-xl font-semibold">
              {sessionDone ? "Session complete" : "You’re caught up"}
            </h2>
            <p className="max-w-md text-muted">
              {sessionDone
                ? `You reviewed ${sessionReviewed} ${sessionReviewed === 1 ? "moment" : "moments"}${sessionAgain ? `, with ${sessionAgain} to revisit soon` : ""}. ${due.length} still ready whenever you want to continue.`
                : "Your saved moments are still in the collection below. Savi will bring them back when they are due."}
            </p>
            {sessionDone && due.length > 0 && (
              <button className={secondaryButton} onClick={() => { setSessionEnd(null); setSessionStopped(false); setSelected(null); }}>
                Continue without a timer
              </button>
            )}
          </div>
        )}
      </section>

      <details className="rounded-2xl border border-border bg-surface">
        <summary className="flex cursor-pointer list-none items-center justify-between gap-4 p-5 marker:hidden">
          <div>
            <h2 className="font-semibold">Review preferences</h2>
            <p className="mt-1 text-sm text-muted">
              Daily limit, AI selection, and learning evidence
            </p>
          </div>
          <span aria-hidden="true" className="text-muted">⌄</span>
        </summary>
        <div className="flex flex-col gap-6 border-t border-border p-5">
          <label className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <span>
              <strong className="block text-sm">New items per day</strong>
              <span className="text-xs text-muted">How many AI picks may enter your queue each day</span>
            </span>
            <select
              aria-label="New items per day"
              className={`savi-select ${secondaryButton}`}
              value={dailyLimit}
              disabled={busy}
              onChange={async (event) => {
                const value = Number(event.target.value);
                setBusy(true);
                try {
                  await api.putSetting("saviDailyAdmissions", value, Date.now());
                  setDailyLimit(value);
                } catch (cause) {
                  setError(String(cause));
                } finally {
                  setBusy(false);
                }
              }}
            >
              {[0, 1, 3, 5, 10, 20].map((number) => (
                <option key={number} value={number}>{number}</option>
              ))}
            </select>
          </label>
          <label className="flex items-start gap-3">
            <input
              className="mt-1"
              type="checkbox"
              checked={autoAdmit}
              disabled={busy}
              onChange={async () => {
                setBusy(true);
                try {
                  const result = await api.putSetting("saviAutoAdmit", !autoAdmit, Date.now());
                  setAutoAdmit(result.value === true);
                } catch (cause) {
                  setError(String(cause));
                } finally {
                  setBusy(false);
                }
              }}
            />
            <span>
              <strong className="block text-sm">Automatically add strong AI picks</strong>
              <span className="text-xs text-muted">Adds candidates within your daily limit; everything else stays saved for you to choose.</span>
            </span>
          </label>
          <label className="flex items-start gap-3">
            <input className="mt-1" type="checkbox" checked={hoverEnabled} disabled={busy || loading} onChange={() => void toggleHover()} />
            <span>
              <strong className="block text-sm">Learn from paused subtitle hovers</strong>
              <span className="text-xs text-muted">After 1.5 seconds, AI can save useful lines from the browser extension.</span>
            </span>
          </label>
          <label className="flex items-start gap-3">
            <input
              className="mt-1"
              type="checkbox"
              checked={recordedHistoryComplete}
              disabled={busy || loading}
              onChange={async () => {
                setBusy(true);
                try {
                  const result = await api.putSetting("saviRecordedHistoryComplete", !recordedHistoryComplete, Date.now());
                  setRecordedHistoryComplete(result.value === true);
                } catch (cause) {
                  setError(String(cause));
                } finally {
                  setBusy(false);
                }
              }}
            />
            <span>
              <strong className="block text-sm">Use Anki and Savi as my complete knowledge baseline</strong>
              <span className="text-xs text-muted">Words absent from both histories count as new when AI evaluates a line.</span>
            </span>
          </label>
          <div className="rounded-xl bg-surface-2 p-4">
            <p className="text-sm font-medium">
              Anki evidence · {ankiKnowledge.state === "syncing"
                ? "refreshing…"
                : ankiKnowledge.lastUpdatedMs
                  ? `${ankiKnowledge.entries.toLocaleString()} entries`
                  : "not refreshed"}
            </p>
            {ankiKnowledge.lastUpdatedMs && (
              <p className="mt-1 text-xs text-muted">Updated {new Date(ankiKnowledge.lastUpdatedMs).toLocaleString()}</p>
            )}
            {ankiKnowledge.note && <p className="mt-2 text-xs text-muted">{ankiKnowledge.note}</p>}
            {ankiKnowledge.truncated && <p className="mt-2 text-xs text-muted">The strongest entries were kept within the snapshot limit.</p>}
            <button className={`${secondaryButton} mt-3`} disabled={ankiKnowledge.state === "syncing"} onClick={() => void refreshAnkiKnowledge(lang, { force: true })}>
              Refresh Anki evidence
            </button>
          </div>
          <details className="rounded-xl border border-border p-4">
            <summary className="cursor-pointer text-sm font-medium">
              AI activity · {decisions.filter((decision) => decision.lang === lang && decision.status === "pending").length} pending
            </summary>
            <p className="my-3 text-xs text-muted">Recent subtitle-hover decisions and the evidence behind them.</p>
            {decisions.filter((decision) => decision.lang === lang).length === 0 ? (
              <p className="text-sm text-muted">No hover candidates assessed yet.</p>
            ) : (
              <ul className="flex flex-col gap-3">
                {decisions.filter((decision) => decision.lang === lang).map((decision) => (
                  <li key={decision.id} className="border-t border-border pt-3">
                    <strong className="text-sm">
                      {decision.status === "saved" ? "Saved" : decision.status === "skipped" ? "Skipped" : "Pending"}
                    </strong>
                    <p lang={lang}>{decision.lineText}</p>
                    <p className="text-sm text-muted">{decision.reason}</p>
                    {decision.model && <p className="text-xs text-muted">{decision.model}</p>}
                  </li>
                ))}
              </ul>
            )}
          </details>
        </div>
      </details>

      <section className="rounded-2xl border border-border bg-surface">
        <button
          className="flex w-full items-center justify-between gap-4 p-5 text-left"
          aria-expanded={showAll}
          onClick={() => setShowAll(!showAll)}
        >
          <span>
            <span className="block font-semibold">Saved from watching</span>
            <span className="mt-1 block text-sm text-muted">{items.filter((candidate) => candidate.lang === lang).length} moments, grouped by show and episode</span>
          </span>
          <span aria-hidden="true" className="text-muted">{showAll ? "⌃" : "⌄"}</span>
        </button>
        {showAll && (
          <div className="flex flex-col gap-5 border-t border-border p-5">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <label className="flex items-center gap-3 text-sm">
                Show
                <select className={`savi-select ${secondaryButton}`} value={filter} onChange={(event) => setFilter(event.target.value)}>
                  <option value="all">Everything</option>
                  <option value="scheduled">In review</option>
                  <option value="candidate">Saved candidates</option>
                  <option value="bookmark">Bookmarks</option>
                  <option value="archived">Archived</option>
                </select>
              </label>
              <button className={secondaryButton} disabled={busy || loading} onClick={() => void load()}>
                Sync now
              </button>
            </div>
            {groupedItems.length === 0 ? (
              <p className="py-4 text-center text-muted">No moments match this filter.</p>
            ) : (
              <div className="flex flex-col gap-4">
                {groupedItems.map((show) => (
                  <div key={show.show} className="overflow-hidden rounded-xl border border-border">
                    <div className="flex items-center justify-between bg-surface-2 px-4 py-3">
                      <h3 className="font-semibold">{show.show}</h3>
                      <span className="text-xs text-muted">
                        {show.episodes.reduce((total, episode) => total + episode.items.length, 0)} moments
                      </span>
                    </div>
                    <div className="divide-y divide-border">
                      {show.episodes.map((episode) => (
                        <details key={episode.id}>
                          <summary className="flex cursor-pointer list-none items-center justify-between gap-4 px-4 py-3 marker:hidden hover:bg-surface-2">
                            <span className="text-sm font-medium">{episode.title}</span>
                            <span className="text-xs text-muted">
                              {episode.items.length} {episode.items.length === 1 ? "item" : "items"} · open
                            </span>
                          </summary>
                          <ul className="flex flex-col gap-2 border-t border-border bg-bg p-3">
                            {episode.items.map((candidate) => (
                              <li key={candidate.id}>
                                <button
                                  className="flex w-full items-start justify-between gap-4 rounded-lg border border-transparent px-3 py-3 text-left hover:border-border hover:bg-surface"
                                  disabled={busy}
                                  onClick={() => setSelected(candidate.id)}
                                >
                                  <span>
                                    <span className="block font-medium">{candidate.focus || candidate.lineText}</span>
                                    <span lang={candidate.lang} className="mt-1 line-clamp-2 block text-sm text-muted">{candidate.lineText}</span>
                                  </span>
                                  <span className="shrink-0 rounded-full bg-surface-2 px-2.5 py-1 text-xs text-muted">{statusLabel(candidate)}</span>
                                </button>
                              </li>
                            ))}
                          </ul>
                        </details>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
