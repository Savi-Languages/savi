import { useEffect, useRef, useState } from "react";
import { useAppLang } from "../lib/appLang";
import { api } from "../lib/instances";
import {
  dueWatchItems,
  reviewAudio,
  watchReviewRequest,
  type WatchReviewItem,
} from "../lib/watchReview";

export default function WatchingReview({ onBack }: { onBack: () => void }) {
  const lang = useAppLang();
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
  const [hoverEnabled, setHoverEnabled] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [revealed, setRevealed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [translation, setTranslation] = useState("");
  const [audioMessage, setAudioMessage] = useState("");
  const requestGeneration = useRef(0);
  const playGeneration = useRef(0);
  const [, setClock] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => setClock(Date.now()), 30000);
    return () => clearInterval(timer);
  }, []);
  const player = useRef<HTMLAudioElement | null>(null);
  const alive = useRef(true);
  const load = async () => {
    setLoading(true);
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
        setError("");
      }
    } catch (e) {
      if (alive.current) setError(String(e));
    } finally {
      if (alive.current) setLoading(false);
    }
  };
  useEffect(() => {
    alive.current = true;
    void load();
    return () => {
      alive.current = false;
      requestGeneration.current++;
      player.current?.pause();
    };
  }, []);
  const due = dueWatchItems(items, lang);
  const item = selected ? items.find((i) => i.id === selected) : due[0];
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
      if (!alive.current || generation !== playGeneration.current) return;
      if (!clip) {
        setAudioMessage(
          "This line has no saved audio on this device. You can still review its text.",
        );
        return;
      }
      player.current?.pause();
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
      const updated = await watchReviewRequest<WatchReviewItem>(
        `/${encodeURIComponent(item.id)}`,
        "PUT",
        { rating },
      );
      setItems((old) => old.map((i) => (i.id === updated.id ? updated : i)));
      setSelected(null);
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
          Gemini 3.1 Pro evaluates new hover candidates. No generic free-model
          fallback. These decisions never mark words known or unknown.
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
                      ? "Selected for review"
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
        <article className="flex flex-col gap-5 rounded-xl border border-border bg-surface p-6">
          <p className="text-sm text-muted">
            {item.show || "Your watching"} · {item.episodeTitle} ·{" "}
            {item.kind === "hover"
              ? "Saved from a paused hover"
              : item.kind === "refresh"
                ? "Brush up"
                : "Pick up"}
          </p>
          <h2 className="text-2xl">
            {item.focus || "What does this line mean?"}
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
                  Got it · 3 days
                </button>
              </div>
            </>
          )}
          <button
            className={`${btn} self-start`}
            disabled={busy}
            onClick={() => void rate(item.dismissed ? "restore" : "dismiss")}
          >
            {item.dismissed ? "Restore to review" : "Dismiss this item"}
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
        <ul className="flex flex-col gap-2">
          {items
            .filter((i) => i.lang === lang)
            .map((i) => (
              <li key={i.id}>
                <button
                  className={`${btn} w-full text-left`}
                  disabled={busy}
                  onClick={() => setSelected(i.id)}
                >
                  {i.focus || i.lineText}
                  <span className="block text-xs text-muted">
                    {i.show} ·{" "}
                    {i.dismissed
                      ? "Dismissed"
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
