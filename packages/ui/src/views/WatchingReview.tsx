import { frontAudioEnabled } from "../lib/reviewCard";
import { speak, speechAvailable, stopSpeaking } from "../lib/speech";
import ReviewLineMeaning from "./ReviewLineMeaning";
import { ApiError } from "../lib/api";
import { formatDuration } from "../lib/format";
import LoadingLabel from "./LoadingLabel";
import PageHeader from "./PageHeader";
import {
  createPlaybackAudio,
  disposePlaybackAudio,
} from "../lib/playbackElement";
import { reviewSourceLink, hasReviewTiming } from "../lib/spotifySource";
import EpisodeSuggestions from "./EpisodeSuggestions";
import EpisodeDiscoveryPanel from "./EpisodeDiscoveryPanel";
import ReviewSentence from "./ReviewSentence";
import ReviewTargetPicker from "./ReviewTargetPicker";
import ReviewCardDetails, { CardDisplayOptions } from "./ReviewCardDetails";
import Icon from "./Icon";
import { readCardDisplay, saveCardDisplay } from "../lib/reviewCard";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useAppLang } from "../lib/appLang";
import {
  refreshAnkiKnowledge,
  useAnkiKnowledgeStatus,
} from "../lib/ankiKnowledge";
import { api, queue } from "../lib/instances";
import { episodeContact } from "../lib/vocabularyEvidence";
import ReviewEpisodeShelf from "./ReviewEpisodeShelf";
import {
  legacyShelfPage,
  reviewShelfUrl,
  type ShelfEpisode,
  type ShelfPage,
  type ShelfQuery,
} from "../lib/reviewEpisodeShelf";
import {
  reviewAudio,
  watchReviewRequest,
  type WatchReviewItem,
} from "../lib/watchReview";

/** Let an index batch finish before polling, and pause while the app sleeps. */
function waitForReviewRetry(signal: AbortSignal, delay: number) {
  return new Promise<void>((resolve, reject) => {
    let timer: number | undefined;
    let elapsed = delay === 0;
    function finish() {
      const visible = document.visibilityState !== "hidden";
      if (!signal.aborted && (!elapsed || !visible)) return;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", finish);
      signal.removeEventListener("abort", finish);
      if (signal.aborted) reject(new DOMException("Cancelled", "AbortError"));
      else resolve();
    }
    if (delay) {
      timer = window.setTimeout(() => {
        elapsed = true;
        finish();
      }, delay);
    }
    document.addEventListener("visibilitychange", finish);
    signal.addEventListener("abort", finish);
    finish();
  });
}

export default function WatchingReview({
  onBack,
  downloadOnLegacy = false,
}: {
  onBack: () => void;
  downloadOnLegacy?: boolean;
}) {
  const lang = useAppLang();
  const [episodeSize, setEpisodeSize] = useState(24);
  const speaking = useRef(false);
  const [cardDisplay, setCardDisplay] = useState(readCardDisplay);
  const ankiKnowledge = useAnkiKnowledgeStatus();
  const [now, setNow] = useState(Date.now);
  const [revision, refreshShelf] = useState(0);
  const legacyItems = useRef<WatchReviewItem[] | null>(null);
  const legacyLoad = useRef<Promise<void> | null>(null);
  const [items, setItems] = useState<WatchReviewItem[]>([]);
  const [show, setShow] = useState<string>();
  const [preferencesOpen, setPreferencesOpen] = useState(false);
  const [discoverOnOpen, setDiscoverOnOpen] = useState(false);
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
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [revealed, setRevealed] = useState(false);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const ratingVersion = useRef(0);
  busyRef.current = busy;
  const [dailyLimit, setDailyLimit] = useState(3);
  const [session, setSession] = useState<{
    show: string;
    title: string;
    key: string;
    next: string | null;
    setNumber: number;
    ids: string[];
    lang: string;
  } | null>(null);
  const [completed, setCompleted] = useState<string[]>([]);
  useEffect(() => {
    if (!session && !show) return;
    const back = (event: Event) => {
      if (event.defaultPrevented) return;
      event.preventDefault();
      if (!busyRef.current) {
        if (session) setSession(null);
        else setShow(undefined);
      }
    };
    window.addEventListener("savi:native-back", back);
    return () => window.removeEventListener("savi:native-back", back);
  }, [session, show]);
  const [sessionReviewed, setSessionReviewed] = useState(0);
  const [sessionAgain, setSessionAgain] = useState(0);
  const [sessionSkipped, setSessionSkipped] = useState(0);
  const [audioState, setAudioState] = useState<
    "idle" | "loading" | "playing" | "paused"
  >("idle");
  const audioRevoke = useRef<(() => void) | undefined>(undefined);
  const pendingAction = useRef<{
    item: string;
    rating: string;
    id: string;
  } | null>(null);
  const reviewCard = useRef<HTMLElement | null>(null);
  const practicePanel = useRef<HTMLElement | null>(null);
  const [translation, setTranslation] = useState<
    { status: "loading" | "error" } | { status: "ready"; text: string } | null
  >(null);
  const [audioMessage, setAudioMessage] = useState("");
  const requestGeneration = useRef(0);
  const playGeneration = useRef(0);
  const player = useRef<HTMLAudioElement | null>(null);
  const alive = useRef(true);
  const pageLifetime = useRef(new AbortController());
  const fetchPage = useCallback(
    async (
      query: ShelfQuery,
      signal = pageLifetime.current.signal,
      onPreparing?: () => void,
    ) => {
      if (legacyLoad.current) await legacyLoad.current;
      if (legacyItems.current)
        return legacyShelfPage(legacyItems.current, query, Date.now());
      const path = reviewShelfUrl(query);
      let delay = 0;
      for (;;) {
        if (delay || document.visibilityState === "hidden")
          await waitForReviewRetry(signal, delay);
        if (signal.aborted) throw new DOMException("Cancelled", "AbortError");
        let batch: ShelfPage;
        try {
          batch = await watchReviewRequest<ShelfPage>(
            path,
            "GET",
            undefined,
            signal,
          );
        } catch (error) {
          if (
            !downloadOnLegacy ||
            signal.aborted ||
            !(error instanceof ApiError) ||
            ![404, 405].includes(error.status)
          )
            throw error;
          await openLegacy();
          return legacyShelfPage(legacyItems.current ?? [], query, Date.now());
        }
        if (!batch.preparing) return batch;
        if (!delay) onPreparing?.();
        delay = Math.min(2000, delay ? delay * 2 : 350);
      }
    },
    [downloadOnLegacy],
  );
  function refreshAfterAdding() {
    if (legacyItems.current)
      void openLegacy()
        .then(() => refreshShelf((n) => n + 1))
        .catch(() => {
          if (alive.current)
            setError("Words saved. Refresh your episodes to see them.");
        });
    else refreshShelf((n) => n + 1);
  }
  function openLegacy() {
    if (legacyLoad.current) return legacyLoad.current;
    const signal = pageLifetime.current.signal;
    legacyLoad.current = watchReviewRequest<{
      items: WatchReviewItem[];
      aiDecisions?: typeof decisions;
    }>("", "GET", undefined, signal)
      .then((loaded) => {
        if (signal.aborted) return;
        legacyItems.current = loaded.items;
        setDecisions(loaded.aiDecisions ?? []);
      })
      .finally(() => {
        legacyLoad.current = null;
      });
    return legacyLoad.current;
  }
  async function loadPreferences() {
    setLoading(true);
    try {
      const { settings } = await api.getSettings();
      if (!alive.current) return;
      setDailyLimit(Number(settings.saviDailyAdmissions?.value ?? 3));
      setAutoAdmit(settings.saviAutoAdmit?.value === true);
      setRecordedHistoryComplete(
        settings.saviRecordedHistoryComplete?.value === true,
      );
      setHoverEnabled(settings.saviSavePausedHovers?.value === true);
    } catch {
      if (alive.current) setError("Couldn’t refresh review preferences.");
    } finally {
      if (alive.current) setLoading(false);
    }
  }
  useEffect(() => {
    alive.current = true;
    pageLifetime.current = new AbortController();
    return () => {
      pageLifetime.current.abort();
      if (speaking.current) stopSpeaking();
      alive.current = false;
      requestGeneration.current++;
      disposePlaybackAudio(player.current);
      audioRevoke.current?.();
    };
  }, []);
  useEffect(() => {
    if (lang !== "ja") return;
    let current = true;
    // Read the saved opt-in before asking for recordings or AI. Settings
    // share the account-scoped cache used elsewhere in the app.
    void api
      .getSettings("episodeDiscovery")
      .then(({ settings }) => {
        if (current)
          setDiscoverOnOpen(settings.saviEpisodeDiscoveries?.value === true);
      })
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [lang]);
  useEffect(() => {
    if (preferencesOpen) void loadPreferences();
  }, [preferencesOpen]);
  // Keep explicit knowledge across episode sessions, including repeated
  // targets.
  const knownFocuses = new Set(
    items
      .filter((i) => i.lang === lang && i.feedback === "already_known")
      .map((i) => i.focus.trim())
      .filter(Boolean),
  );
  const savedItems = items.filter(
    (i) =>
      i.lang === lang &&
      !i.dismissed &&
      i.feedback !== "already_known" &&
      !knownFocuses.has(i.focus.trim()),
  );
  const ready = (i: WatchReviewItem) =>
    i.kind === "discovery"
      ? i.state === "scheduled" && i.dueAtMs <= now
      : (i.state ?? "scheduled") !== "scheduled" || i.dueAtMs <= now;
  const filteredItems = savedItems.filter(ready);
  const remaining =
    session?.lang === lang
      ? session.ids.filter(
          (id) =>
            !completed.includes(id) && filteredItems.some((i) => i.id === id),
        )
      : [];
  const item = items.find((i) => i.id === remaining[0]);
  useEffect(() => {
    if (!session || busy || legacyItems.current) return;
    const controller = new AbortController();
    let refreshing = false;
    async function refresh() {
      if (refreshing || !session || document.visibilityState !== "visible")
        return;
      refreshing = true;
      const version = ratingVersion.current;
      try {
        // Other devices can grade or archive a card while this set is open.
        // Refresh only IDs already in the set, including manually added words.
        const refreshed: WatchReviewItem[] = [];
        for (let i = 0; i < session.ids.length; i += 24) {
          const batch = await fetchPage(
            {
              lang,
              all: false,
              show: session.show,
              episode: session.key,
              ids: session.ids.slice(i, i + 24),
              limit: 24,
            },
            controller.signal,
          );
          refreshed.push(...batch.items);
        }
        if (!controller.signal.aborted && version === ratingVersion.current)
          setItems(refreshed);
      } catch {
        // Keep the active practice card available across transient outages.
      } finally {
        refreshing = false;
      }
    }
    const timer = window.setInterval(refresh, 60_000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [session, busy, fetchPage, lang]);
  function startEpisode(episode: ShelfEpisode, batch: ShelfPage) {
    setCompleted([]);
    setSessionReviewed(0);
    setSessionAgain(0);
    setSessionSkipped(0);
    setError("");
    setNow(Date.now());
    setItems(batch.items);
    setSession({
      show: episode.show,
      title: episode.title,
      key: episode.key,
      next: batch.next,
      setNumber: 1,
      lang,
      ids: batch.items.map((i) => i.id),
    });
  }
  function addSelectedTargets(added: WatchReviewItem[]) {
    if (legacyItems.current)
      legacyItems.current = [
        ...legacyItems.current.filter((i) => !added.some((a) => a.id === i.id)),
        ...added,
      ];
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
    setTranslation(null);
    setCompleted((previous) =>
      previous.includes(id) ? previous : [...previous, id],
    );
  }
  useLayoutEffect(() => {
    requestGeneration.current++;
    playGeneration.current++;
    if (speaking.current) stopSpeaking();
    speaking.current = false;
    setRevealed(false);
    setTranslation(null);
    setAudioMessage("");
    setAudioState("idle");
    disposePlaybackAudio(player.current);
    player.current = null;
    audioRevoke.current?.();
    audioRevoke.current = undefined;
    if (item && session !== null) {
      const list = practicePanel.current?.closest("main");
      if (list) list.scrollTop = 0;
      reviewCard.current?.focus({ preventScroll: true });
    }
  }, [item?.id, session === null]);
  useLayoutEffect(() => {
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
  }, [item, session, audioState, revealed]);
  async function play(restart = false) {
    if (
      !item ||
      (!revealed &&
        item.learningKind !== "listening" &&
        !frontAudioEnabled()) ||
      (!hasReviewTiming(item) && !speechAvailable()) ||
      (audioState === "loading" && !restart)
    )
      return;
    if (speaking.current) {
      playGeneration.current++;
      speaking.current = false;
      stopSpeaking();
      setAudioState("idle");
      setAudioMessage("");
      if (!restart) return;
    }
    if (audioState === "playing" && !restart) {
      player.current?.pause();
      return;
    }
    if (!restart && audioState === "paused" && player.current) {
      const generation = playGeneration.current;
      setAudioState("loading");
      try {
        await player.current.play();
      } catch {
        if (alive.current && generation === playGeneration.current) {
          setAudioState("idle");
          setAudioMessage("Audio could not play. Try again.");
        }
      }
      return;
    }
    const generation = ++playGeneration.current;
    const fallback = () => {
      if (
        !alive.current ||
        generation !== playGeneration.current ||
        speaking.current
      )
        return;
      const text = item.lineText.trim() || item.focus.trim();
      if (!text || !speechAvailable()) {
        setAudioState("idle");
        setAudioMessage("This line has no saved audio or available voice.");
        return;
      }
      const version = ++playGeneration.current;
      const valid = () => alive.current && version === playGeneration.current;
      disposePlaybackAudio(player.current);
      player.current = null;
      audioRevoke.current?.();
      audioRevoke.current = undefined;
      speaking.current = true;
      let started = false;
      speak(text, item.lang, {
        onStart() {
          if (!valid()) return;
          started = true;
          setAudioState("playing");
          setAudioMessage("Device voice");
        },
        onDone() {
          if (!valid()) return;
          speaking.current = false;
          setAudioState("idle");
          setAudioMessage(
            started ? "" : "This line has no saved audio or available voice.",
          );
        },
      });
    };
    if (restart) player.current?.pause();
    setAudioMessage("");
    setAudioState("loading");
    try {
      const clip = await reviewAudio(item);
      if (!alive.current || generation !== playGeneration.current) {
        clip?.revoke?.();
        return;
      }
      if (!clip) return fallback();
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
        if (active())
          setAudioState(
            audio.currentTime >= clip.endMs / 1000 || audio.ended
              ? "idle"
              : "paused",
          );
      });
      audio.addEventListener("ended", () => {
        if (active()) setAudioState("idle");
      });
      audio.addEventListener(
        "loadedmetadata",
        () => {
          if (!alive.current || generation !== playGeneration.current) return;
          audio.currentTime = clip.startMs / 1000;
          void audio.play().catch(() => {
            if (!active()) return;
            fallback();
          });
        },
        { once: true },
      );
      audio.addEventListener("timeupdate", () => {
        if (audio.currentTime >= clip.endMs / 1000) audio.pause();
      });
      audio.addEventListener("error", () => {
        if (!active()) return;
        fallback();
      });
      audio.load();
    } catch {
      if (!alive.current || generation !== playGeneration.current) return;
      fallback();
    }
  }
  async function rate(rating: string) {
    if (!item || busyRef.current) return;
    const owner = queue.currentOwner();
    busyRef.current = true;
    ratingVersion.current++;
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
      const actionId = pendingAction.current.id;
      const updated = await watchReviewRequest<WatchReviewItem>(
        `/${encodeURIComponent(item.id)}`,
        "PUT",
        { rating, actionId },
      );
      episodeContact(owner, item, rating, actionId);
      if (!alive.current) return;
      if (legacyItems.current)
        legacyItems.current = legacyItems.current.map((i) =>
          i.id === updated.id ? updated : i,
        );
      pendingAction.current = null;
      setNow(Date.now());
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
      busyRef.current = false;
      setBusy(false);
    }
  }
  async function reveal() {
    if (!item) return;
    const generation = requestGeneration.current;
    setRevealed(true);
    // Selected extra targets receive their definition from the rich card.
    // Do not block ratings on a redundant whole-sentence translation.
    if (
      item.meaning ||
      item.kind === "learn" ||
      (translation && translation.status !== "error")
    )
      return;
    setTranslation({ status: "loading" });
    try {
      const surrounding = item.context ?? [];
      const context = surrounding.includes(item.lineText)
        ? surrounding
        : [...surrounding, item.lineText];
      const result = await api.translate(
        item.focus || item.lineText,
        "en",
        item.lang,
        context.join("\n"),
        item.focus ? undefined : "sentence",
      );
      if (!result.text?.trim()) throw Error("Empty translation");
      if (alive.current && generation === requestGeneration.current)
        setTranslation({ status: "ready", text: result.text.trim() });
    } catch {
      if (alive.current && generation === requestGeneration.current)
        setTranslation({ status: "error" });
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
      <PageHeader
        title={session?.title ?? show ?? "Review by episode"}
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
          session ? setSession(null) : show ? setShow(undefined) : onBack()
        }
        backDisabled={busy}
      />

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
            <article
              key={item.id}
              ref={reviewCard}
              tabIndex={-1}
              className={
                "flex min-w-0 scroll-mt-4 flex-col gap-4 p-4 outline-none " +
                "sm:p-6"
              }
            >
              <div className="flex flex-col gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="min-w-0 break-words text-2xl font-semibold">
                    {item.learningKind === "listening" && !revealed
                      ? "What did you hear?"
                      : item.focus || "What does this line mean?"}
                  </h2>
                  <button
                    className="ml-auto min-h-11 text-sm text-accent"
                    disabled={busy}
                    onClick={() => void rate("already_known")}
                  >
                    I already know this
                  </button>
                </div>
                {!revealed &&
                  item.learningKind !== "listening" &&
                  item.lineText !== item.focus && (
                    <p
                      lang={item.lang}
                      className={
                        "whitespace-pre-line break-words " +
                        "text-xl leading-relaxed"
                      }
                    >
                      {item.lineText}
                    </p>
                  )}
              </div>

              {(revealed ||
                item.learningKind === "listening" ||
                frontAudioEnabled()) &&
                (hasReviewTiming(item) || speechAvailable()) && (
                  <div className="grid gap-2">
                    {hasReviewTiming(item) && (
                      <p className="text-sm text-muted tabular-nums">
                        Episode line at{" "}
                        {formatDuration(
                          Math.floor(item.lineStartMs / 1000) * 1000,
                        )}
                      </p>
                    )}
                    <button
                      className={`${primaryButton} w-full sm:w-fit`}
                      disabled={audioState === "loading"}
                      onClick={() => void play()}
                      aria-keyshortcuts="s"
                      title="Press S to replay this card’s audio"
                    >
                      {audioState === "loading" ? (
                        <LoadingLabel>Loading audio…</LoadingLabel>
                      ) : audioState === "playing" ? (
                        speaking.current ? (
                          "Stop voice"
                        ) : (
                          "Pause audio"
                        )
                      ) : (
                        <>
                          <Icon name="play" size={14} className="mr-1.5" />
                          {audioState === "paused"
                            ? "Resume audio"
                            : hasReviewTiming(item)
                              ? "Play episode audio"
                              : "Play with device voice"}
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
                  </div>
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
                    {item.meaning ? (
                      <p className="mt-3 leading-relaxed text-muted">
                        {item.meaning}
                      </p>
                    ) : translation?.status === "ready" ? (
                      <div className="mt-3">
                        <p>{translation.text}</p>
                        <small className="text-muted">
                          Machine translation
                        </small>
                      </div>
                    ) : translation?.status === "loading" ? (
                      <p className="mt-3" role="status">
                        <LoadingLabel>Translating…</LoadingLabel>
                      </p>
                    ) : translation?.status === "error" ? (
                      <p className="mt-3" role="status">
                        Translation unavailable.{" "}
                        <button
                          className="linklike"
                          onClick={() => void reveal()}
                        >
                          Retry translation
                        </button>
                      </p>
                    ) : null}
                  </div>
                  {item.focus &&
                    item.lineText.trim() &&
                    item.lineText !== item.focus && (
                      <ReviewLineMeaning
                        lang={item.lang}
                        line={item.lineText}
                        context={item.context}
                      />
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

              {revealed && (
                <ReviewCardDetails item={item} display={cardDisplay} />
              )}
              {revealed && (
                <div className="episode-grades">
                  {!item.dismissed && (
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        className={secondaryButton}
                        aria-label="Review again soon, about 10 minutes"
                        disabled={busy}
                        onClick={() =>
                          void rate(
                            (item.state ?? "scheduled") === "scheduled"
                              ? "again"
                              : "episode_again",
                          )
                        }
                      >
                        Again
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
                        aria-label="I remembered it"
                        disabled={busy}
                        onClick={() =>
                          void rate(
                            (item.state ?? "scheduled") === "scheduled"
                              ? "good"
                              : "episode_good",
                          )
                        }
                      >
                        Remembered
                      </button>
                    </div>
                  )}
                </div>
              )}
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
              <h2 className="text-xl font-semibold">
                {session.next ? "Set complete" : "Episode complete"}
              </h2>
              <p className="max-w-md text-muted">
                {sessionReviewed} reviewed · {sessionSkipped} skipped
                {sessionAgain ? ` · ${sessionAgain} to revisit soon` : ""}
              </p>
              {session.next && (
                <button
                  className={primaryButton}
                  disabled={busy}
                  onClick={async () => {
                    setBusy(true);
                    setError("");
                    try {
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
                className={primaryButton}
                onClick={() => setSession(null)}
              >
                Choose another episode
              </button>
            </div>
          )}
        </section>
      )}

      {lang === "ja" && !session && (
        <EpisodeSuggestions onSaved={refreshAfterAdding} />
      )}
      <details
        hidden={!!session}
        className="rounded-2xl border border-border bg-surface"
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
          <span aria-hidden="true" className="text-muted">
            ⌄
          </span>
        </summary>
        <div className="flex flex-col gap-6 border-t border-border p-5">
          <label className="flex items-center justify-between gap-3">
            Cards per episode set
            <select
              className="rounded-lg bg-surface-2 p-3"
              value={episodeSize}
              onChange={(e) => setEpisodeSize(Number(e.target.value))}
            >
              {[5, 10, 15, 20, 24].map((n) => (
                <option key={n}>{n}</option>
              ))}
            </select>
          </label>
          <CardDisplayOptions
            value={cardDisplay}
            onChange={(value) => {
              setCardDisplay(value);
              saveCardDisplay(value);
            }}
          />
          {lang === "ja" && (preferencesOpen || discoverOnOpen) && (
            <EpisodeDiscoveryPanel
              expanded={preferencesOpen && !session}
              onEnabledChange={setDiscoverOnOpen}
              items={items}
              onAdded={refreshAfterAdding}
            />
          )}
          <label
            className={
              "flex flex-col gap-2 sm:flex-row sm:items-center " +
              "sm:justify-between"
            }
          >
            <span>
              <strong className="block text-sm">New hover items per day</strong>
              <span className="text-xs text-muted">
                Up to 20 hover picks, plus a separate allowance of 10 episode
                discoveries
              </span>
            </span>
            <select
              aria-label="New hover items per day"
              className={`savi-select ${secondaryButton}`}
              style={{ fontSize: "1rem" }}
              value={dailyLimit}
              disabled={busy}
              onChange={async (event) => {
                const value = Number(event.target.value);
                setBusy(true);
                try {
                  await api.putSetting(
                    "saviDailyAdmissions",
                    value,
                    Date.now(),
                  );
                  setDailyLimit(value);
                } catch (cause) {
                  setError(String(cause));
                } finally {
                  setBusy(false);
                }
              }}
            >
              {[0, 1, 3, 5, 10, 20].map((number) => (
                <option key={number} value={number}>
                  {number}
                </option>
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
                Words absent from both histories count as new when AI evaluates
                a line.
              </span>
            </span>
          </label>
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
          <details
            className="rounded-xl border border-border p-4"
            onToggle={(event) => {
              if (
                event.target === event.currentTarget &&
                event.currentTarget.open &&
                !legacyItems.current
              ) {
                void watchReviewRequest<{ aiDecisions: typeof decisions }>(
                  "/activity",
                )
                  .then((value) => {
                    if (alive.current) setDecisions(value.aiDecisions);
                  })
                  .catch(() => {
                    if (alive.current)
                      setError("Couldn’t load recent AI activity.");
                  });
              }
            }}
          >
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
    </div>
  );
}
