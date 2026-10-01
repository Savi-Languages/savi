import { prepareEpisodeVocabulary } from '../lib/reviewPreparation';
import { resolveSidecar } from '../lib/audioSource';
import EpisodeDiscoveryPanel from './EpisodeDiscoveryPanel';
import ReviewSentence from './ReviewSentence';
import ReviewTargetPicker from './ReviewTargetPicker';
import ReviewCardDetails, { CardDisplayOptions } from "./ReviewCardDetails";
import Icon from "./Icon";
import { readCardDisplay, saveCardDisplay } from "../lib/reviewCard";
import { useEffect, useMemo, useRef, useState } from "react";
import { immersionLibrary } from "../lib/immersion";
import type { LibraryEpisode } from "../lib/driveLibrary";
import { useAppLang } from "../lib/appLang";
import {
  refreshAnkiKnowledge,
  useAnkiKnowledgeStatus,
} from "../lib/ankiKnowledge";
import { api } from "../lib/instances";
import {
  reviewAudio,
  isWatchReviewReady,
  watchReviewRequest,
  type WatchReviewItem,
} from "../lib/watchReview";

export default function WatchingReview({ onBack }: { onBack: () => void }) {
  const lang = useAppLang();
  const [cardDisplay, setCardDisplay] = useState(readCardDisplay);
  const ankiKnowledge = useAnkiKnowledgeStatus();
  const [now, setNow] = useState(Date.now);
  const reviewRevision = useRef(0);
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
  const [workerHealth,setWorkerHealth] = useState<string>();
  const [contentProgress,setContentProgress] = useState<Array<{episodeId:string;status:string;count:number;nextAttemptAtMs:number}>>([]);
  const [analysisJobs,setAnalysisJobs] = useState<Array<{id:string;status:string;reasonCode?:string}>>([]);
  const [vocabularyOwned,setVocabularyOwned] = useState(false);
  const [backgroundAvailable,setBackgroundAvailable] = useState(false);
  const [correctionsAvailable,setCorrectionsAvailable] = useState(false);
  const [backgroundReview, setBackgroundReview] = useState(false);
  const [autoAdmit, setAutoAdmit] = useState(false);
  const [recordedHistoryComplete, setRecordedHistoryComplete] = useState(false);
  const [hoverEnabled, setHoverEnabled] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [lastKnown, setLastKnown] = useState<WatchReviewItem | null>(null);
  const correctionId = useRef<{item:string;action:string;id:string} | null>(null);
  const [revealed, setRevealed] = useState(false);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  busyRef.current = busy;
  const reviewLoadInFlight = useRef(false);
  const [dailyLimit, setDailyLimit] = useState(3);
  const [session, setSession] = useState<{
    show: string;
    title: string;
    ids: string[];
    lang: string;
  } | null>(null);
  const [completed, setCompleted] = useState<string[]>([]);
  useEffect(() => {
    if (!session) return;
    const back = (event: Event) => {
      event.preventDefault();
      setSession(null);
    };
    window.addEventListener("savi:native-back", back);
    return () => window.removeEventListener("savi:native-back", back);
  }, [session]);
  const [sessionReviewed, setSessionReviewed] = useState(0);
  const [sessionAgain, setSessionAgain] = useState(0);
  const [sessionSkipped, setSessionSkipped] = useState(0);
  const [recordedEpisodes, setRecordedEpisodes] = useState<LibraryEpisode[]>(
    [],
  );
  const [libraryWarning, setLibraryWarning] = useState("");
  const [audioState, setAudioState] = useState<"idle" | "loading" | "playing">(
    "idle",
  );
  const audioRevoke = useRef<(() => void) | undefined>(undefined);
  const pendingAction = useRef<{
    item: string;
    rating: string;
    id: string;
  } | null>(null);
  const reviewCard = useRef<HTMLElement | null>(null);
  const practicePanel = useRef<HTMLElement | null>(null);
  const [translation, setTranslation] = useState("");
  const [audioMessage, setAudioMessage] = useState("");
  const requestGeneration = useRef(0);
  const playGeneration = useRef(0);
  const player = useRef<HTMLAudioElement | null>(null);
  const alive = useRef(true);
  useEffect(()=>{
    if(!backgroundReview)return;
    let cancelled=false;
    void (async()=>{for(const episode of recordedEpisodes){if(cancelled)return;try{const sidecar=await resolveSidecar(episode);if(cancelled)return;await prepareEpisodeVocabulary(episode,sidecar);}catch{if(!cancelled)setLibraryWarning('Some vocabulary preparation is pending. Open the episode again when its transcript is available.');}}})();
    return()=>{cancelled=true};
  },[backgroundReview,recordedEpisodes]);
  const load = async (background = false) => {
    if (reviewLoadInFlight.current || (background && busyRef.current)) return;
    reviewLoadInFlight.current = true;
    const revision = reviewRevision.current;
    if (!background) setLoading(true);
    try {
      const reviewPromise = watchReviewRequest<{
        items: WatchReviewItem[];
        savePausedHovers: boolean;
        aiDecisions?: typeof decisions;
        backgroundAnalysis?: typeof analysisJobs;
        contentProgress?: typeof contentProgress;
        knowledgeRevision?: number;
        workerHealth?: string;
      }>();
      const [reviewResult, settingsResult] = await Promise.allSettled([
        reviewPromise,
        background ? Promise.resolve(null) : api.getSettings(),
      ]);
      if (reviewResult.status === "rejected") throw reviewResult.reason;
      const r = reviewResult.value;
      if (alive.current && revision === reviewRevision.current) {
        setNow(Date.now());
        setItems(r.items);
        setDecisions(r.aiDecisions ?? []);
        setAnalysisJobs(r.backgroundAnalysis ?? []);
        setContentProgress(r.contentProgress ?? []);
        setWorkerHealth(r.workerHealth);
        setBackgroundAvailable(r.backgroundAnalysis !== undefined);
        setCorrectionsAvailable(typeof r.knowledgeRevision === "number");
        setHoverEnabled(r.savePausedHovers);
        if (!background && settingsResult.status === "fulfilled") {
          const settings = settingsResult.value;
          if (settings && alive.current) {
            setDailyLimit(
              Number(settings.settings.saviDailyAdmissions?.value ?? 3),
            );
            setAutoAdmit(settings.settings.saviAutoAdmit?.value === true);
            setBackgroundReview(settings.settings.saviBackgroundReview?.value === true);
            setVocabularyOwned(settings.settings.saviVocabularyBootstrapped?.value === true);
            setRecordedHistoryComplete(
              settings.settings.saviRecordedHistoryComplete?.value === true,
            );
          }
        } else if (!background && settingsResult.status === "rejected") {
          setError(
            "Review preferences could not be refreshed. Your practice queue " +
              "is still available.",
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
      disposePlaybackAudio(player.current);
      audioRevoke.current?.();
    };
  }, []);
  useEffect(() => {
    const refresh = () => {
      setNow(Date.now());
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
  function refreshLibrary() {
    void immersionLibrary()
      .then(({ episodes, warnings }) => {
        if (alive.current) {
          setRecordedEpisodes(episodes);
          setLibraryWarning(
            warnings.length
              ? "Some recordings could not be loaded. Episodes with saved " +
                  "review items are still available."
              : "",
          );
        }
      })
      .catch(() => {
        if (alive.current)
          setLibraryWarning(
            "Recordings could not be loaded. Your saved review items are " +
              "still available.",
          );
      });
  }
  useEffect(() => {
    setSession(null);
    refreshLibrary();
  }, [lang]);
  // Keep explicit knowledge across episode sessions, including repeated targets.
  const knownFocuses = new Set(items.filter(i => i.lang === lang && i.feedback === "already_known" && !i.learningPoint && i.learningKind !== "listening").map(i => i.focus.trim()).filter(Boolean));
  const savedItems = items.filter(i => i.lang === lang && !i.dismissed && i.feedback !== "already_known" && (i.learningPoint || i.learningKind === "listening" || !knownFocuses.has(i.focus.trim())));
  const ready = (i: WatchReviewItem) => isWatchReviewReady(i, now);
  const filteredItems = savedItems.filter(ready);
  const remaining =
    session?.lang === lang
      ? session.ids.filter(
          (id) =>
            !completed.includes(id) && filteredItems.some((i) => i.id === id),
        )
      : [];
  const item = items.find((i) => i.id === remaining[0]);
  function startEpisode(
    show: string,
    title: string,
    episodeItems: WatchReviewItem[],
  ) {
    setCompleted([]);
    setSessionReviewed(0);
    setSessionAgain(0);
    setSessionSkipped(0);
    setError("");
    setSession({ show, title, lang, ids: episodeItems.map((i) => i.id) });
  }
  function addSelectedTargets(added: WatchReviewItem[]) {
    setItems((old) => [
      ...old.filter((i) => !added.some((a) => a.id === i.id)),
      ...added,
    ]);
    setSession((old) => {
      if (!old || !item || !old.ids.includes(item.id)) return old;
      const extra = added
        .filter(
          (a) =>
            a.episodeId === item.episodeId &&
            a.lang === old.lang &&
            !old.ids.includes(a.id),
        )
        .map((a) => a.id);
      const index = old.ids.indexOf(item.id) + 1;
      return {
        ...old,
        ids: [...old.ids.slice(0, index), ...extra, ...old.ids.slice(index)],
      };
    });
  }
  function finishItem(id: string) {
    setRevealed(false);
    setTranslation("");
    setCompleted((previous) =>
      previous.includes(id) ? previous : [...previous, id],
    );
  }
  useEffect(() => {
    requestGeneration.current++;
    playGeneration.current++;
    setRevealed(false);
    setTranslation("");
    setAudioMessage("");
    setAudioState("idle");
    player.current?.pause();
    if (item && session !== null) {
      practicePanel.current?.scrollIntoView({ block: "start" });
      reviewCard.current?.focus({ preventScroll: true });
    }
  }, [item?.id, session === null]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (
        !item ||
        !session ||
        event.defaultPrevented ||
        event.repeat ||
        event.isComposing ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        event.key.toLowerCase() !== "s"
      )
        return;
      const target = event.target;
      if (
        target instanceof Element &&
        target.closest(
          'input, textarea, select, [role="textbox"], ' +
            '[contenteditable]:not([contenteditable="false"])',
        )
      )
        return;
      event.preventDefault();
      void play(true);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [item, session, audioState]);
  async function play(restart = false) {
    if (!item || (audioState === "loading" && !restart)) return;
    if (audioState === "playing" && !restart) {
      player.current?.pause();
      return;
    }
    const generation = ++playGeneration.current;
    if (restart) player.current?.pause();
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
          "This line has no saved audio on this device. You can still review " +
            "its text.",
        );
        return;
      }
      disposePlaybackAudio(player.current);
      audioRevoke.current?.();
      audioRevoke.current = clip.revoke;
      const audio = createPlaybackAudio(clip.url, {
        startMs: clip.startMs,
        endMs: clip.endMs,
      });
      player.current = audio;
      const active = () =>
        alive.current && generation === playGeneration.current;
      audio.addEventListener("playing", () => {
        if (active()) setAudioState("playing");
      });
      audio.addEventListener("pause", () => {
        if (active()) setAudioState("idle");
      });
      audio.addEventListener("ended", () => {
        if (active()) setAudioState("idle");
      });
      audio.addEventListener(
        "loadedmetadata",
        () => {
          if (!alive.current || generation !== playGeneration.current) return;
          const mm = Math.floor(clip.startMs / 60000);
          const ss = String(Math.floor(clip.startMs / 1000) % 60).padStart(
            2,
            "0",
          );
          setAudioMessage(`Episode line at ${mm}:${ss}.`);
          audio.currentTime = clip.startMs / 1000;
          void audio.play().catch(() => {
            if (!active()) return;
            setAudioState("idle");
            setAudioMessage(
              "Audio could not play. Try Play episode audio again.",
            );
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
  function preparationStatus(episodeId: string): string {
    if (!backgroundReview) return "";
    const rows=contentProgress.filter(r=>r.episodeId.replace(/:/g,"_")===episodeId.replace(/:/g,"_"));
    const count=(states:string[])=>rows.filter(r=>states.includes(r.status)).reduce((n,r)=>n+r.count,0);
    if (!rows.length) return "Waiting for a transcript to sync and prepare";
    const failed=count(["failed"]), pending=count(["queued","retry","running"]), prepared=count(["ready","complete"]);
    if (count(["staged"])) return `${prepared} lines prepared · waiting for the complete transcript upload`;
    if (failed) return `${prepared} lines prepared · ${failed} need attention`;
    if (pending) return `${prepared} lines prepared · ${pending} preparing`;
    if (count(["budget_wait"])) return `${prepared} lines prepared · analysis limit reached; resumes after the daily reset`;
    if (count(["deferred"])) return `${prepared} lines prepared · some lines need more context`;
    if (count(["superseded"]) && !prepared) return "Source transcript changed or was removed; waiting for current context";
    if (count(["paused"])) return "Vocabulary preparation paused";
    return `${prepared} lines prepared · hover a subtitle to select vocabulary for review`;
  }

  async function correctVocabulary(target: WatchReviewItem, action: "learn" | "undo_known") {
    if (busy || !correctionsAvailable) return;
    setBusy(true); setError(""); reviewRevision.current++;
    if (correctionId.current?.item !== target.id || correctionId.current.action !== action) {
      correctionId.current = {item:target.id,action,id:crypto.randomUUID()};
    }
    try {
      const updated = await watchReviewRequest<WatchReviewItem>(`/${encodeURIComponent(target.id)}`, "PUT", {rating:action,actionId:correctionId.current.id});
      correctionId.current=null;
      setItems(old=>[...old.filter(i=>i.id!==updated.id),updated]);
      if (action === "undo_known") setLastKnown(null);
      setNow(Date.now());
    } catch (e) {setError(String(e));}
    finally {setBusy(false);}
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
      reviewRevision.current++;
      const updated = await watchReviewRequest<WatchReviewItem>(
        `/${encodeURIComponent(item.id)}`,
        "PUT",
        { rating, actionId: pendingAction.current.id },
      );
      pendingAction.current = null;
      setNow(Date.now());
      if (rating === "already_known" && correctionsAvailable) setLastKnown(item);
      if (rating === "already_known" && item.learningPoint) {
        const pointId=item.learningPoint.id;
        setItems(old=>old.filter(i=>i.learningKind === "listening" || i.learningPoint?.id !== pointId));
      }
      setItems((old) =>
        old.some((i) => i.id === updated.id)
          ? old.map((i) => (i.id === updated.id ? updated : i))
          : [...old, updated],
      );
      if (
        [
          "again",
          "hard",
          "good",
          "easy",
          "episode_again",
          "episode_good",
        ].includes(rating)
      ) {
        finishItem(item.id);
        setSessionReviewed((count) => count + 1);
        if (rating === "again" || rating === "episode_again")
          setSessionAgain((count) => count + 1);
      } else if (!["admit", "listening", "restore"].includes(rating)) {
        finishItem(item.id);
        setSessionSkipped((count) => count + 1);
      }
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
    // Selected extra targets receive their definition from the rich card.
    // Do not block ratings on a redundant whole-sentence translation.
    if (item.meaning || translation || item.kind === "learn") return;
    setBusy(true);
    try {
      const r = await api.translate(item.lineText, "en", item.lang);
      if (alive.current && generation === requestGeneration.current)
        setTranslation(r.text);
    } catch {
      if (alive.current && generation === requestGeneration.current)
        setTranslation(
          "Translation unavailable. Replay the line and explain it in your " +
            "own words; you can revisit it later.",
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
  const groupedItems = useMemo(() => {
    const shows = new Map<
      string,
      Map<string, { title: string; items: WatchReviewItem[] }>
    >();
    for (const candidate of savedItems) {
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
    for (const recorded of recordedEpisodes) {
      if (recorded.lang !== lang) continue;
      const show = recorded.show || "Other watching";
      if (!shows.has(show)) shows.set(show, new Map());
      const episodes = shows.get(show)!;
      const exists = [...episodes.entries()].some(
        ([id, episode]) =>
          id === recorded.id ||
          (recorded.captureId &&
            id.replace(/[^a-zA-Z0-9._-]+/g, "_") === recorded.captureId) ||
          episode.title === recorded.title,
      );
      if (!exists)
        episodes.set(recorded.id, { title: recorded.title, items: [] });
    }
    return [...shows.entries()]
      .map(([show, episodes]) => ({
        show,
        episodes: [...episodes.entries()]
          .map(([id, episode]) => ({ id, ...episode, ready: episode.items.filter(ready), nextDue: Math.min(...episode.items.filter(i => isWatchReviewReady(i, Number.MAX_SAFE_INTEGER) && i.dueAtMs > now).map(i => i.dueAtMs)), items: [...episode.items].sort((a, b) => a.lineStartMs - b.lineStartMs || a.createdAtMs - b.createdAtMs || a.id.localeCompare(b.id)) }))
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
  }, [items, lang, recordedEpisodes, now]);
  const secondaryButton =
    "rounded-xl border border-border bg-surface-2 px-4 py-2.5 text-sm " +
    "font-medium text-text transition-colors hover:border-accent " +
    "disabled:opacity-50";
  const primaryButton =
    "rounded-xl bg-accent px-5 py-3 font-semibold text-accent-ink " +
    "transition-opacity hover:opacity-90 disabled:opacity-50";
  return (
    <div
      className={
        "watching-review mx-auto flex w-full min-w-0 max-w-4xl flex-col " +
        "gap-6 " +
        "px-3 py-6 sm:px-8 sm:py-8"
      }
    >
      <header className="flex flex-col gap-4">
        <button
          className="self-start text-sm font-medium text-muted hover:text-text"
          disabled={busy}
          onClick={() => (session ? setSession(null) : onBack())}
        >
          {session ? "Back to episodes" : "← Review"}
        </button>
        <div
          className={
            "flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between"
          }
        >
          <div>
            <h1 className="text-3xl font-semibold tracking-tight">
              {session ? session.title : "Review by episode"}
            </h1>
            <p className="mt-2 text-muted">
              {session
                ? session.show
                : "Choose an episode to review its new and due items."}
            </p>
          </div>
        </div>
      </header>

      {lastKnown && <div role="status" className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-surface-2 p-4 text-sm">
        <span>{lastKnown.focus} marked known.</span>
        <button className={secondaryButton} disabled={busy} onClick={()=>void correctVocabulary(lastKnown,"undo_known")}>Undo known</button>
      </div>}
      {backgroundReview && workerHealth && workerHealth !== "healthy" && <p role="alert" className="text-sm text-amber-700">Vocabulary preparation is waiting for the background service to recover. Saved requests are retained; retrying them will not restart the service.</p>}
      {error && (
        <div
          role="alert"
          className={
            "flex flex-col gap-3 rounded-xl border border-warning bg-surface " +
            "px-4 py-3 text-sm sm:flex-row sm:items-center sm:justify-between"
          }
        >
          <span>{error}</span>
          <button className={secondaryButton} onClick={() => void load()}>
            Try again
          </button>
        </div>
      )}

      {!session ? (
        <>
        {lang === "ja" && !backgroundReview && !vocabularyOwned && <EpisodeDiscoveryPanel episodes={recordedEpisodes} items={items} onAdded={() => void load(true)} />}
        {correctionsAvailable && savedItems.some(i=>i.state==="candidate") && <details className="rounded-xl border border-border p-4">
          <summary className="cursor-pointer font-medium">Optional vocabulary · {savedItems.filter(i=>i.state==="candidate").length}</summary>
          <p className="my-3 text-sm text-muted">These words are waiting for your choice or the daily allowance. They are not in scheduled practice.</p>
          <ul className="flex max-h-96 flex-col gap-4 overflow-auto">{savedItems.filter(i=>i.state==="candidate").map(candidate=><li key={candidate.id} className="flex flex-wrap items-start justify-between gap-3 border-t border-border pt-3">
            <div className="min-w-0 flex-1"><strong>{candidate.focus}</strong><p className="text-sm text-muted">{candidate.meaning}</p><p className="mt-1 text-sm">{candidate.lineText}</p></div>
            <button className={secondaryButton} disabled={busy} onClick={()=>void correctVocabulary(candidate,"learn")}>Learn this</button>
          </li>)}</ul>
        </details>}
        <section aria-label="Episodes" className="flex flex-col gap-4">
          <div className="flex items-center justify-between gap-3">
            <p className="text-sm text-muted">{groupedItems.reduce((n, show) => n + show.episodes.length, 0)} episodes · {filteredItems.length} items ready</p>
            <button className={secondaryButton} disabled={busy || loading} onClick={() => { void load(); refreshLibrary(); }}>Sync now</button>
          </div>
          {libraryWarning && <p className="text-sm text-muted">{libraryWarning}</p>}
          {loading ? <p className="p-8 text-center text-muted">Loading your episodes…</p> : groupedItems.length === 0 ? (
            <div className="rounded-2xl border border-border bg-surface p-8 text-center">
              <h2 className="text-xl font-semibold">No saved episodes yet</h2>
              <p className="mt-2 text-muted">Saved words and subtitle moments from your watching will appear here by episode.</p>
            </div>
          ) : groupedItems.map(show => (
            <div key={show.show} className="overflow-hidden rounded-2xl border border-border bg-surface">
              <div className="flex items-center justify-between gap-3 bg-surface-2 px-5 py-4">
                <h2 className="font-semibold">{show.show}</h2>
                <span className="text-sm text-muted">{show.episodes.length} {show.episodes.length === 1 ? "episode" : "episodes"}</span>
              </div>
              <div className="divide-y divide-border">
                {show.episodes.map(episode => (
                  <button key={episode.id} aria-label={`Review ${show.show}, ${episode.title}, ${episode.ready.length} items ready`}
                    className="flex min-h-20 w-full items-center justify-between gap-4 px-5 py-4 text-left transition-colors hover:bg-surface-2 disabled:cursor-default disabled:opacity-60"
                    disabled={busy || episode.ready.length === 0}
                    onClick={() => startEpisode(show.show, episode.title, episode.items.filter(ready))}>
                    <span className="min-w-0">
                      <span className="block font-medium">{episode.title}</span>
                      <span className="mt-1 block text-sm text-muted">{episode.ready.length} {episode.ready.length === 1 ? "item" : "items"} ready{episode.items.length === 0 ? " · No saved review items yet" : ` · ${episode.items.length} saved`}</span>
                      {backgroundReview && <span className="mt-1 block text-xs text-muted">{preparationStatus(episode.id)}</span>}
                      {Number.isFinite(episode.nextDue) && <span className="mt-1 block text-xs text-muted">Next review {new Date(episode.nextDue).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</span>}
                    </span>
                    {episode.ready.length > 0 && <span aria-hidden="true" className="shrink-0 text-accent">Start →</span>}
                  </button>
                ))}
              </div>
            </div>
          ))}
        </section>
        </>
      ) : (
      <section ref={practicePanel} className="scroll-mt-4 overflow-hidden rounded-2xl border border-border bg-surface shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border bg-surface-2 px-5 py-4">
          <span className="text-sm font-semibold">Episode session</span>
          <span role="status" className="text-sm text-muted">{item ? `Item ${session.ids.length - remaining.length + 1} of ${session.ids.length}` : "Session finished"}</span>
        </div>
        <div role="progressbar" aria-label="Episode progress" aria-valuemin={0} aria-valuemax={session.ids.length} aria-valuenow={session.ids.length - remaining.length} className="h-1 w-full bg-surface-2">
          <div className="h-full bg-accent transition-all" style={{ width: `${100 * (session.ids.length - remaining.length) / (session.ids.length || 1)}%` }} />
        </div>
        {loading ? (
          <div className="p-8 text-center text-muted">Loading your next moment…</div>
        ) : item ? (
          <article
            key={item.id}
            ref={reviewCard}
            tabIndex={-1}
            className="flex min-w-0 scroll-mt-4 flex-col gap-4 p-4 outline-none sm:p-6"
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2 text-xs font-medium">
                <span className="rounded-full bg-accent-dim px-3 py-1 text-accent">
                  {item.kind === "discovery" ? "AI discovery" : item.kind === "hover"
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
              <button className={secondaryButton} disabled={busy} onClick={() => void rate("already_known")}>
                I already know this
              </button>
            </div>
            {libraryWarning && (
              <p className="text-sm text-muted">{libraryWarning}</p>
            )}
            {loading ? (
              <p className="p-8 text-center text-muted">
                Loading your episodes…
              </p>
            ) : groupedItems.length === 0 ? (
              <div
                className={
                  "rounded-2xl border border-border bg-surface p-8 text-center"
                }
              >
                <h2 className="text-xl font-semibold">No saved episodes yet</h2>
                <p className="mt-2 text-muted">
                  Saved words and subtitle moments from your watching will
                  appear here by episode.
                </p>
              </div>
            ) : (
              groupedItems.map((show) => (
                <div
                  key={show.show}
                  className={
                    "overflow-hidden rounded-2xl border border-border " +
                    "bg-surface"
                  }
                >
                  <div
                    className={
                      "flex items-center justify-between gap-3 bg-surface-2 " +
                      "px-5 py-4"
                    }
                  >
                    <h2 className="font-semibold">{show.show}</h2>
                    <span
                      className={
                        "shrink-0 whitespace-nowrap text-sm text-muted"
                      }
                    >
                      {show.episodes.length}{" "}
                      {show.episodes.length === 1 ? "episode" : "episodes"}
                    </span>
                  </div>
                  <div className="divide-y divide-border">
                    {show.episodes.map((episode) => (
                      <button
                        key={episode.id}
                        aria-label={
                          `Review ${show.show}, ${episode.title}, ` +
                          `${episode.ready.length} items ready`
                        }
                        className={
                          "flex min-h-20 w-full items-center justify-between " +
                          "gap-4 px-5 py-4 text-left transition-colors " +
                          "hover:bg-surface-2 disabled:cursor-default " +
                          "disabled:opacity-60"
                        }
                        disabled={busy || episode.ready.length === 0}
                        onClick={() =>
                          startEpisode(
                            show.show,
                            episode.title,
                            episode.items.filter(ready),
                          )
                        }
                      >
                        <span className="min-w-0">
                          <span className="block font-medium">
                            {episode.title}
                          </span>
                          <span className="mt-1 block text-sm text-muted">
                            {episode.ready.length}{" "}
                            {episode.ready.length === 1 ? "item" : "items"}{" "}
                            ready
                            {episode.items.length === 0
                              ? " · No saved review items yet"
                              : ` · ${episode.items.length} saved`}
                          </span>
                          {Number.isFinite(episode.nextDue) && (
                            <span className="mt-1 block text-xs text-muted">
                              Next review{" "}
                              {new Date(episode.nextDue).toLocaleString(
                                undefined,
                                {
                                  month: "short",
                                  day: "numeric",
                                  hour: "numeric",
                                  minute: "2-digit",
                                },
                              )}
                            </span>
                          )}
                        </span>
                        {episode.ready.length > 0 && (
                          <span
                            aria-hidden="true"
                            className="shrink-0 text-accent"
                          >
                            Start →
                          </span>
                        )}
                      </button>
                    ))}
                  </div>
                </div>
              ))
            )}
          </section>
        </>
      ) : (
        <section
          ref={practicePanel}
          className={
            "scroll-mt-4 overflow-hidden rounded-2xl border border-border " +
            "bg-surface shadow-sm"
          }
        >
          <div
            className={
              "flex flex-wrap items-center justify-between gap-3 border-b " +
              "border-border bg-surface-2 px-5 py-4"
            }
          >
            <span className="text-sm font-semibold">Episode session</span>
            <span role="status" className="text-sm text-muted">
              {item
                ? `Item ${session.ids.length - remaining.length + 1} of ` +
                  `${session.ids.length}`
                : "Session finished"}
            </span>
          </div>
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
          {loading ? (
            <div className="p-8 text-center text-muted">
              Loading your next moment…
            </div>
          ) : item ? (
            <article
              key={item.id}
              ref={reviewCard}
              tabIndex={-1}
              className={
                "flex min-w-0 scroll-mt-4 flex-col gap-4 p-4 outline-none " +
                "sm:p-6"
              }
            >
              <div
                className={"flex flex-wrap items-center justify-between gap-3"}
              >
                <div
                  className={
                    "flex flex-wrap items-center gap-2 text-xs font-medium"
                  }
                >
                  <span
                    className={
                      "rounded-full bg-accent-dim px-3 py-1 text-accent"
                    }
                  >
                    {item.kind === "discovery"
                      ? "AI discovery"
                      : item.kind === "hover"
                        ? "Paused moment"
                        : item.kind === "refresh"
                          ? "Brush up"
                          : "Pick up"}
                  </span>
                  <span className="text-muted">
                    {item.show || "Your watching"}
                  </span>
                  {item.episodeTitle && (
                    <>
                      <span aria-hidden="true" className="text-muted">
                        ·
                      </span>
                      <span className="text-muted">{item.episodeTitle}</span>
                    </>
                  )}
                </div>
                <button
                  className={secondaryButton}
                  disabled={busy}
                  onClick={() => void rate("already_known")}
                >
                  I already know this
                </button>
              </div>

              <div className="flex flex-col gap-2">
                <h2 className="text-2xl font-semibold leading-snug sm:text-3xl">
                  {item.learningKind === "listening" && !revealed
                    ? "What did you hear?"
                    : item.focus || "What does this line mean?"}
                </h2>
              </div>

              {hasReviewTiming(item) && (
                <div className="flex flex-wrap gap-2">
                  <button
                    className={`${primaryButton} w-full sm:w-fit`}
                    disabled={audioState === "loading"}
                    onClick={() => void play()}
                    aria-keyshortcuts="s"
                    title="Press S to replay this card’s audio"
                  >
                    {audioState === "loading" ? (
                      "Loading audio…"
                    ) : audioState === "playing" ? (
                      "Pause audio"
                    ) : (
                      <>
                        <Icon name="play" size={14} className="mr-1.5" />
                        Play episode audio
                      </>
                    )}
                    <kbd
                      aria-hidden="true"
                      className={
                        "review-shortcut ml-3 rounded border " +
                        "border-current/30 " +
                        "px-1.5 py-0.5 text-xs font-normal"
                      }
                    >
                      S
                    </kbd>
                  </button>
                  <button
                    className={secondaryButton}
                    onClick={() => void play(true)}
                    aria-label="Replay from start"
                  >
                    Replay from start
                  </button>
                </div>
              )}
              {!hasReviewTiming(item) && (
                <p className="text-sm text-muted">
                  Untimed text · exact line replay is unavailable. Open the
                  source to listen.
                </p>
              )}
              {reviewSourceLink(item) && (
                <a
                  className="text-accent underline py-2"
                  href={reviewSourceLink(item)!.url}
                  target="_blank"
                  rel="noreferrer"
                >
                  {reviewSourceLink(item)!.label}
                </a>
              )}
              {audioMessage && (
                <p role="status" className="text-sm text-muted">
                  {audioMessage}
                </p>
              )}

              {!revealed ? (
                <div
                  className={"flex flex-col gap-3 border-t border-border pt-4"}
                >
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
                <div
                  className={"flex flex-col gap-4 border-t border-border pt-4"}
                >
                  <div className="rounded-xl bg-surface-2 p-3 sm:p-4">
                    <ReviewSentence
                      key={item.id}
                      text={item.lineText}
                      lang={item.lang}
                    />
                    <p className="mt-3 leading-relaxed text-muted">
                      {item.meaning ||
                        translation ||
                        (busy ? "Translating…" : "")}
                    </p>
                    {!item.meaning && translation && (
                      <p className="mt-3 text-xs text-muted">
                        Machine translation — use the scene to confirm the
                        nuance.
                      </p>
                    )}
                  </div>
                  {!item.dismissed && (
                    <div className="grid gap-3 sm:grid-cols-2">
                      <button
                        className={secondaryButton}
                        disabled={busy}
                        onClick={() =>
                          void rate(
                            (item.state ?? "scheduled") === "scheduled"
                              ? "again"
                              : "episode_again",
                          )
                        }
                      >
                        Review again soon
                        <span
                          className={
                            "mt-1 block text-xs font-normal text-muted"
                          }
                        >
                          About 10 minutes
                        </span>
                      </button>
                      <button
                        className={primaryButton}
                        disabled={busy}
                        onClick={() =>
                          void rate(
                            (item.state ?? "scheduled") === "scheduled"
                              ? "good"
                              : "episode_good",
                          )
                        }
                      >
                        I remembered it
                        <span
                          className={
                            "mt-1 block text-xs font-normal opacity-80"
                          }
                        >
                          Savi chooses the next interval
                        </span>
                      </button>
                    </div>
                  )}
                  {item.reason && (
                    <details className="text-sm">
                      <summary
                        className={
                          "cursor-pointer font-medium text-muted " +
                          "hover:text-text"
                        }
                      >
                        Why Savi picked this
                      </summary>
                      <p className="mt-3 leading-relaxed text-muted">
                        {item.reason}
                      </p>
                    </details>
                  )}
                </div>
              )}

              <button
                className={
                  "self-end py-2 text-sm text-muted hover:text-text " +
                  "disabled:opacity-50"
                }
                disabled={busy}
                onClick={() => {
                  finishItem(item.id);
                  setSessionSkipped((n) => n + 1);
                }}
              >
                Skip for now
              </button>
              {revealed && (
                <ReviewTargetPicker
                  key={item.id}
                  item={item}
                  onAdded={addSelectedTargets}
                />
              )}
              <CardDisplayOptions
                value={cardDisplay}
                onChange={(value) => {
                  setCardDisplay(value);
                  saveCardDisplay(value);
                }}
              />
              {revealed && (
                <ReviewCardDetails item={item} display={cardDisplay} />
              )}
              <details className="border-t border-border pt-5">
                <summary
                  className={
                    "cursor-pointer text-sm font-medium text-muted " +
                    "hover:text-text"
                  }
                >
                  More options
                </summary>
                <div className="mt-4 flex flex-col gap-4">
                  <div className="flex flex-wrap gap-2">
                    {item.state !== "bookmark" && (
                      <button
                        className={secondaryButton}
                        disabled={busy}
                        onClick={() => void rate("bookmark")}
                      >
                        Save as bookmark
                      </button>
                    )}
                    <button
                      className={secondaryButton}
                      disabled={busy}
                      onClick={() => void rate("listening")}
                    >
                      I knew it, but missed the sound
                    </button>
                    <button
                      className={secondaryButton}
                      disabled={busy}
                      onClick={() => void rate("interesting")}
                    >
                      Interesting, not for study
                    </button>
                    <button
                      className={secondaryButton}
                      disabled={busy}
                      onClick={() => void rate("too_hard")}
                    >
                      Too hard for now
                    </button>
                    <button
                      className={secondaryButton}
                      disabled={busy}
                      onClick={() =>
                        void rate(item.dismissed ? "restore" : "dismiss")
                      }
                    >
                      {item.dismissed ? "Restore item" : "Archive item"}
                    </button>
                  </div>
                  {item.feedback && (
                    <p className="text-sm text-muted">
                      Your last choice: {item.feedback.replace(/_/g, " ")}
                    </p>
                  )}
                </div>
              </details>
            </article>
          ) : (
            <div className="flex flex-col items-center gap-3 p-10 text-center">
              <div
                className={
                  "flex h-12 w-12 items-center justify-center rounded-full " +
                  "bg-accent-dim text-accent"
                }
              >
                <Icon name="check" size={24} />
              </div>
              <h2 className="text-xl font-semibold">Episode complete</h2>
              <p className="max-w-md text-muted">
                {sessionReviewed} reviewed · {sessionSkipped} skipped
                {sessionAgain ? ` · ${sessionAgain} to revisit soon` : ""}
              </p>
              <p className="max-w-md text-sm text-muted">
                You’ve reached the end of this episode’s saved items. Any
                ratings you gave are saved; skipped items remain available.
              </p>
              <button
                className={primaryButton}
                onClick={() => setSession(null)}
              >
                Choose another episode
              </button>
            </div>
          )}
        </section>
      )}

      {!session && <details className="rounded-2xl border border-border bg-surface">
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
          <label className="flex items-start gap-3">
            <input type="checkbox" checked={backgroundReview} disabled={busy || loading || !backgroundAvailable} onChange={async()=>{
              setBusy(true);try { const r=await api.putSetting("saviBackgroundReview",!backgroundReview,Date.now());setBackgroundReview(r.value===true); } catch(e){setError(String(e));}finally{setBusy(false);}
            }} />
            <span><strong className="block text-sm">Prepare vocabulary in the background</strong><span className="text-xs text-muted">Analyze Japanese subtitles on the server ahead of review. Paused hovers add uncovered vocabulary using your Savi baseline. Anki stays a one-time source.</span>{!backgroundAvailable && <span className="block text-xs text-muted">Available after the background-review server update.</span>}</span>
          </label>
          <label className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <span>
              <strong className="block text-sm">New hover items per day</strong>
              <span className="text-xs text-muted">{backgroundReview || vocabularyOwned ? "Up to 20 new vocabulary items; due reviews do not use this allowance" : "Up to 20 hover picks, plus a separate allowance of 10 episode discoveries"}</span>
            </span>
          </summary>
          <div className="flex flex-col gap-6 border-t border-border p-5">
            <label
              className={
                "flex flex-col gap-2 sm:flex-row sm:items-center " +
                "sm:justify-between"
              }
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
          {!backgroundReview && !vocabularyOwned && <><label className="flex items-start gap-3">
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
          </>}
          {backgroundReview && <>

          <p className="text-sm text-muted" role="status">
            Background vocabulary: {contentProgress.filter(j=>['staged','queued','running','retry'].includes(j.status)).reduce((n,j)=>n+j.count,0)} preparing · {contentProgress.filter(j=>['ready','complete'].includes(j.status)).reduce((n,j)=>n+j.count,0)} prepared · {contentProgress.filter(j=>j.status==='failed').reduce((n,j)=>n+j.count,0)} need attention. Preparing a sentence does not add it to practice.
          </p>{contentProgress.some(j=>['failed','deferred'].includes(j.status)) && <button className={secondaryButton} disabled={busy} onClick={async()=>{setBusy(true);try{await watchReviewRequest('/retry','POST',{});await load();}catch(e){setError(String(e));}finally{setBusy(false);}}}>Retry vocabulary analysis</button>}</>}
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
                    const result = await api.putSetting(
                      "saviAutoAdmit",
                      !autoAdmit,
                      Date.now(),
                    );
                    setAutoAdmit(result.value === true);
                  } catch (cause) {
                    setError(String(cause));
                  } finally {
                    setBusy(false);
                  }
                }}
              />
              <span>
                <strong className="block text-sm">
                  Automatically add strong AI picks
                </strong>
                <span className="text-xs text-muted">
                  Adds candidates within your daily limit; everything else stays
                  saved for you to choose.
                </span>
              </span>
            </label>
            <label className="flex items-start gap-3">
              <input
                className="mt-1"
                type="checkbox"
                checked={hoverEnabled}
                disabled={busy || loading}
                onChange={() => void toggleHover()}
              />
              <span>
                <strong className="block text-sm">
                  Learn from paused subtitle hovers
                </strong>
                <span className="text-xs text-muted">
                  After 1.5 seconds, AI can save useful lines from the browser
                  extension.
                </span>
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
                    const result = await api.putSetting(
                      "saviRecordedHistoryComplete",
                      !recordedHistoryComplete,
                      Date.now(),
                    );
                    setRecordedHistoryComplete(result.value === true);
                  } catch (cause) {
                    setError(String(cause));
                  } finally {
                    setBusy(false);
                  }
                }}
              />
              <span>
                <strong className="block text-sm">
                  Use Anki and Savi as my complete knowledge baseline
                </strong>
                <span className="text-xs text-muted">
                  Words absent from both histories count as new when AI
                  evaluates a line.
                </span>
              </span>
            </label>
            <div className="rounded-xl bg-surface-2 p-4">
              <p className="text-sm font-medium">
                Anki evidence ·{" "}
                {ankiKnowledge.state === "syncing"
                  ? "refreshing…"
                  : ankiKnowledge.lastUpdatedMs
                    ? `${ankiKnowledge.entries.toLocaleString()} entries`
                    : "not refreshed"}
              </p>
              {ankiKnowledge.lastUpdatedMs && (
                <p className="mt-1 text-xs text-muted">
                  Updated{" "}
                  {new Date(ankiKnowledge.lastUpdatedMs).toLocaleString()}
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
            <details className="rounded-xl border border-border p-4">
              <summary className="cursor-pointer text-sm font-medium">
                AI activity ·{" "}
                {
                  decisions.filter(
                    (decision) =>
                      decision.lang === lang && decision.status === "pending",
                  ).length
                }{" "}
                pending
              </summary>
              <p className="my-3 text-xs text-muted">
                Recent subtitle-hover decisions and the evidence behind them.
              </p>
              {decisions.filter((decision) => decision.lang === lang).length ===
              0 ? (
                <p className="text-sm text-muted">
                  No hover candidates assessed yet.
                </p>
              ) : (
                <ul className="flex flex-col gap-3">
                  {decisions
                    .filter((decision) => decision.lang === lang)
                    .map((decision) => (
                      <li
                        key={decision.id}
                        className="border-t border-border pt-3"
                      >
                        <strong className="text-sm">
                          {decision.status === "saved"
                            ? "Saved"
                            : decision.status === "skipped"
                              ? "Skipped"
                              : "Pending"}
                        </strong>
                        <p lang={lang}>{decision.lineText}</p>
                        <p className="text-sm text-muted">{decision.reason}</p>
                        {decision.model && (
                          <p className="text-xs text-muted">{decision.model}</p>
                        )}
                      </li>
                    ))}
                </ul>
              )}
            </details>
          </div>
        </details>
      )}
    </div>
  );
}
