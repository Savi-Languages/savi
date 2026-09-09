import { useEffect, useRef, useState } from "react";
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
  const audioRevoke = useRef<(() => void) | undefined>(undefined);
  const pendingAction = useRef<{
    item: string;
    rating: string;
    id: string;
  } | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const reviewCard = useRef<HTMLElement | null>(null);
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
      const r = await watchReviewRequest<{
        items: WatchReviewItem[];
        savePausedHovers: boolean;
        aiDecisions?: typeof decisions;
      }>();
      if (alive.current) {
        setItems(r.items);
        setDecisions(r.aiDecisions ?? []);
        setHoverEnabled(r.savePausedHovers);
        if (!background) {
          const settings = await api.getSettings();
          if (alive.current) {
            setDailyLimit(
              Number(settings.settings.saviDailyAdmissions?.value ?? 3),
            );
            setAutoAdmit(settings.settings.saviAutoAdmit?.value === true);
            setRecordedHistoryComplete(
              settings.settings.saviRecordedHistoryComplete?.value === true,
            );
          }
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
  const sessionDone =
    sessionStopped || (sessionEnd !== null && Date.now() >= sessionEnd);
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
    player.current?.pause();
  }, [item?.id]);
  async function play() {
    if (!item) return;
    const generation = ++playGeneration.current;
    setAudioMessage("");
    try {
      const clip = await reviewAudio(item);
      if (!alive.current || generation !== playGeneration.current) {
        clip?.revoke?.();
        return;
      }
      if (!clip) {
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
            .catch(() =>
              setAudioMessage("Audio could not play. Try Replay again."),
            );
        },
        { once: true },
      );
      audio.addEventListener("timeupdate", () => {
        if (audio.currentTime >= clip.endMs / 1000) audio.pause();
      });
      audio.addEventListener("error", () =>
        setAudioMessage("Audio is unavailable. Your review item is saved."),
      );
      audio.load();
    } catch {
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
      if (["again", "hard", "good", "easy"].includes(rating)) setSelected(null);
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
  const btn =
    "rounded-lg border border-border bg-surface-2 px-4 py-2 text-text disabled:opacity-50";
  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-5 p-6">
      <button className={`${btn} self-start`} onClick={onBack}>
        Back to Review
      </button>
      <h1 className="text-2xl font-semibold">From your watching</h1>
      <p className="text-muted">
        Useful expressions and lines you paused over. {due.length} ready to
        revisit.
      </p>
      <div className="flex flex-wrap gap-3">
        <button
          className={btn}
          onClick={() => {
            setSessionEnd(Date.now() + 180000);
            setSessionStopped(false);
            setSelected(null);
          }}
        >
          Start a 3-minute session
        </button>
        {sessionEnd !== null && !sessionDone && (
          <button className={btn} onClick={() => setSessionStopped(true)}>
            Finish for now
          </button>
        )}
        {sessionDone && (
          <p role="status">
            Session finished. Remaining reviews stay due; nothing is marked
            complete automatically.
          </p>
        )}
      </div>
      <label className="flex gap-3 items-center">
        New reviews per day (UTC)
        <select
          className={`savi-select ${btn}`}
          value={dailyLimit}
          disabled={busy}
          onChange={async (e) => {
            const value = Number(e.target.value);
            setBusy(true);
            try {
              await api.putSetting("saviDailyAdmissions", value, Date.now());
              setDailyLimit(value);
            } catch (e) {
              setError(String(e));
            } finally {
              setBusy(false);
            }
          }}
        >
          {[0, 1, 3, 5, 10, 20].map((n) => (
            <option key={n} value={n}>
              {n}
            </option>
          ))}
        </select>
      </label>
      <label className="flex items-center gap-3">
        <input
          type="checkbox"
          checked={autoAdmit}
          disabled={busy}
          onChange={async () => {
            setBusy(true);
            try {
              const r = await api.putSetting(
                "saviAutoAdmit",
                !autoAdmit,
                Date.now(),
              );
              setAutoAdmit(r.value === true);
            } catch (e) {
              setError(String(e));
            } finally {
              setBusy(false);
            }
          }}
        />
        Automatically admit AI-selected candidates within my daily budget
      </label>
      <p className="text-sm text-muted">
        AI suggestions wait as candidates unless automatic admission is enabled.
        Saving a moment creates no review deadline. Admit the ones you want to
        learn; new admissions pause when 20 moments are due.
      </p>
      <label className="flex items-center gap-3">
        <input
          type="checkbox"
          checked={hoverEnabled}
          disabled={busy || loading}
          onChange={() => void toggleHover()}
        />
        Let AI select useful lines from paused hovers (1.5 seconds)
      </label>
      <p className="text-xs text-muted">
        Requires the updated Savi browser extension. Saved lines appear here
        after sync; dismiss any accidental saves.
      </p>
      <label className="flex items-center gap-3">
        <input
          type="checkbox"
          checked={recordedHistoryComplete}
          disabled={busy || loading}
          onChange={async () => {
            setBusy(true);
            try {
              const r = await api.putSetting(
                "saviRecordedHistoryComplete",
                !recordedHistoryComplete,
                Date.now(),
              );
              setRecordedHistoryComplete(r.value === true);
            } catch (e) {
              setError(String(e));
            } finally {
              setBusy(false);
            }
          }}
        />
        Treat my Anki and Savi history as everything I know
      </label>
      <p className="text-xs text-muted">
        Words absent from both histories count as new for AI recommendations.
        This does not mark words unknown or automatically add reviews.
      </p>
      <div className="rounded-lg border border-border p-3">
        <p className="text-sm">
          Anki evidence: {ankiKnowledge.state === "syncing"
            ? "refreshing…"
            : ankiKnowledge.lastUpdatedMs
              ? `${ankiKnowledge.entries.toLocaleString()} entries · updated ${new Date(ankiKnowledge.lastUpdatedMs).toLocaleString()}`
              : "not refreshed in this app session"}
        </p>
        {ankiKnowledge.note && (
          <p className="text-xs text-muted mt-1">{ankiKnowledge.note}</p>
        )}
        {ankiKnowledge.truncated && (
          <p className="text-xs text-muted mt-1">
            The strongest entries were kept within the snapshot safety limit.
          </p>
        )}
        <button
          className={`${btn} mt-3`}
          disabled={ankiKnowledge.state === "syncing"}
          onClick={() => void refreshAnkiKnowledge(lang, { force: true })}
        >
          Refresh Anki evidence
        </button>
      </div>
      <details className="rounded-lg border border-border p-3">
        <summary className="cursor-pointer">
          Recent AI decisions ·{" "}
          {
            decisions.filter((d) => d.lang === lang && d.status === "pending")
              .length
          }{" "}
          pending
        </summary>
        <p className="text-xs text-muted my-3">
          Strong AI evaluates new hover candidates against your selected
          knowledge baseline. These decisions never mark words known or unknown.
        </p>
        {decisions.filter((d) => d.lang === lang).length === 0 ? (
          <p className="text-sm text-muted">
            No hover candidates assessed yet.
          </p>
        ) : (
          <ul className="flex flex-col gap-3">
            {decisions
              .filter((d) => d.lang === lang)
              .map((d) => (
                <li key={d.id} className="border-t border-border pt-3">
                  <strong>
                    {d.status === "saved"
                      ? "Review candidate"
                      : d.status === "skipped"
                        ? "Skipped"
                        : "Pending assessment"}
                  </strong>
                  <p lang={lang}>{d.lineText}</p>
                  <p className="text-sm text-muted">{d.reason}</p>
                  {d.model && <p className="text-xs text-muted">{d.model}</p>}
                </li>
              ))}
          </ul>
        )}
      </details>
      {error && (
        <p role="alert">
          {error}{" "}
          <button className={btn} onClick={() => void load()}>
            Retry
          </button>
        </p>
      )}
      {loading ? (
        <p>Loading saved lines…</p>
      ) : item ? (
        <article ref={reviewCard} tabIndex={-1} className="flex flex-col gap-5 rounded-xl border border-border bg-surface p-6">
          <p className="text-sm text-muted">
            {item.show || "Your watching"} · {item.episodeTitle} ·{" "}
            {item.kind === "hover"
              ? "Saved from a paused hover"
              : item.kind === "refresh"
                ? "Brush up"
                : "Pick up"}
          </p>
          <h2 className="text-2xl">
            {item.learningKind === "listening" && !revealed
              ? "What did you hear?"
              : item.focus || "What does this line mean?"}
          </h2>
          <button className={`${btn} self-start`} onClick={() => void play()}>
            Replay episode line
          </button>
          {audioMessage && <p className="text-sm text-muted">{audioMessage}</p>}
          {!revealed ? (
            <>
              <p>
                Listen, recall the meaning, then reveal the line and
                explanation.
              </p>
              <button
                className={btn}
                disabled={busy}
                onClick={() => void reveal()}
              >
                Reveal line & meaning
              </button>
            </>
          ) : (
            <>
              <p lang={item.lang} className="text-xl leading-relaxed">
                {item.lineText}
              </p>
              <p className="leading-relaxed">
                {item.meaning || translation || (busy ? "Translating…" : "")}
              </p>
              {!item.meaning && translation && (
                <p className="text-xs text-muted">
                  Machine translation; check it against the scene.
                </p>
              )}
              {item.reason && (
                <p className="text-sm text-muted">{item.reason}</p>
              )}
              {(item.state ?? "scheduled") === "scheduled" &&
                !item.dismissed && (
                  <div className="flex flex-wrap gap-3">
                    <button
                      className={btn}
                      disabled={busy}
                      onClick={() => void rate("again")}
                    >
                      Again · 10 minutes
                    </button>
                    <button
                      className={btn}
                      disabled={busy}
                      onClick={() => void rate("good")}
                    >
                      Got it · adaptive interval
                    </button>
                  </div>
                )}
            </>
          )}
          <div className="flex flex-wrap gap-2">
            {(item.state ?? "scheduled") !== "scheduled" && (
              <button
                className={btn}
                disabled={busy}
                onClick={() => void rate("admit")}
              >
                Add to review
              </button>
            )}
            {item.state !== "bookmark" && (
              <button
                className={btn}
                disabled={busy}
                onClick={() => void rate("bookmark")}
              >
                Keep as bookmark
              </button>
            )}
            <button
              className={btn}
              disabled={busy}
              onClick={() => void rate("listening")}
            >
              I know the meaning, but missed the sound
            </button>
          </div>
          <details>
            <summary>Adjust this learning choice</summary>
            <div className="flex flex-wrap gap-2 mt-3">
              <button
                className={btn}
                disabled={busy}
                onClick={() => void rate("already_known")}
              >
                I already know this learning point
              </button>
              <button
                className={btn}
                disabled={busy}
                onClick={() => void rate("interesting")}
              >
                Interesting, but not for study
              </button>
              <button
                className={btn}
                disabled={busy}
                onClick={() => void rate("too_hard")}
              >
                Too hard for now
              </button>
            </div>
            <p className="text-xs text-muted">
              This changes this moment's review status, not your word knowledge
              or Anki cards.
            </p>
          </details>
          {item.feedback && (
            <p className="text-sm text-muted">
              Your feedback: {item.feedback.replace(/_/g, " ")}
            </p>
          )}
          {item.context?.length ? (
            <details>
              <summary>Scene context</summary>
              {item.context.map((line, i) => (
                <p key={i} lang={lang}>
                  {line}
                </p>
              ))}
            </details>
          ) : null}
          <button
            className={`${btn} self-start`}
            disabled={busy}
            onClick={() => void rate(item.dismissed ? "restore" : "dismiss")}
          >
            {item.dismissed ? "Restore item" : "Archive this item"}
          </button>
          <p className="text-xs text-muted">
            These revisit choices do not mark the words in the sentence known or
            unknown.
          </p>
        </article>
      ) : (
        <p>No lines due right now. Saved lines remain in your collection.</p>
      )}
      <button
        className={btn}
        disabled={busy || loading}
        onClick={() => void load()}
      >
        Refresh saved lines
      </button>
      <button className={btn} onClick={() => setShowAll(!showAll)}>
        {showAll ? "Hide saved items" : "Browse saved items"}
      </button>
      {showAll && (
        <label>
          Show{" "}
          <select
            className={`savi-select ${btn}`}
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          >
            {["all", "candidate", "bookmark", "scheduled", "archived"].map(
              (f) => (
                <option key={f} value={f}>
                  {f}
                </option>
              ),
            )}
          </select>
        </label>
      )}
      {showAll && (
        <ul className="flex flex-col gap-2">
          {items
            .filter(
              (i) =>
                i.lang === lang &&
                (filter === "all" ||
                  (filter === "archived"
                    ? i.dismissed
                    : !i.dismissed && (i.state ?? "scheduled") === filter)),
            )
            .map((i) => (
              <li key={i.id}>
                <button
                  className={`${btn} w-full text-left`}
                  disabled={busy}
                  onClick={() => {
                    setSelected(i.id);
                    reviewCard.current?.scrollIntoView({ block: "start" });
                    reviewCard.current?.focus({ preventScroll: true });
                  }}
                >
                  {i.focus || i.lineText} ·{" "}
                  {i.dismissed ? "archived" : (i.state ?? "scheduled")}
                  <span className="block text-xs text-muted">
                    {i.show} ·{" "}
                    {i.dismissed
                      ? "Archived"
                      : (i.state ?? "scheduled") !== "scheduled"
                        ? "Saved for later · no deadline"
                        : i.dueAtMs > Date.now()
                          ? `Revisit ${new Date(i.dueAtMs).toLocaleString()}`
                          : "Ready"}
                  </span>
                </button>
              </li>
            ))}
        </ul>
      )}
    </div>
  );
}
