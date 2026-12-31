import {
  reviewPreferences,
  roamingReviewSize,
} from "../../lib/reviewPreferences";
import { episodeRating } from "../../lib/episodeRating";
import * as subtitles from "../../lib/useSubtitleReviewPreferences";
import { studyProgress } from "../../lib/studyProgress";
import { readingAccountScope } from "../../lib/readingRepository";
import { playAfterReveal } from "../CardPreferences";

import { stopSpeaking } from "../../lib/speech";
import { disposePlaybackAudio } from "../../lib/playbackElement";
import { rememberTargets } from "../../lib/watchTargets";
import { readCardDisplay } from "../../lib/reviewCard";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useAppLang } from "../../lib/appLang";
import { useAnkiKnowledgeStatus } from "../../lib/ankiKnowledge";
import { guardAccount } from "../../lib/accountSubject";
import { api, queue } from "../../lib/instances";
import { episodeContact } from "../../lib/vocabularyEvidence";

import {
  isUncommittedBookmark,
  type ShelfEpisode,
  type ShelfPage,
} from "../../lib/reviewEpisodeShelf";
import {
  watchReviewRequest,
  type WatchReviewItem,
} from "../../lib/watchReview";
import {
  useWatchingReviewPlayback,
  type WatchingAudioState,
} from "./useWatchingReviewPlayback";
import { useWatchingReviewShelf } from "./useWatchingReviewShelf";

export interface WatchingEpisodeSet {
  show: string;
  title: string;
  key: string;
  next: string | null;
  setNumber: number;
  ids: string[];
  lang: string;
}

export type WatchingTranslation =
  { status: "loading" | "error" } | { status: "ready"; text: string } | null;

export function useWatchingReviewSession(
  initialShow: string | undefined,
  downloadForSession: boolean,
) {
  const lang = useAppLang();
  const defaults = () => {
    try {
      return reviewPreferences(readingAccountScope(), lang);
    } catch {
      return { mode: "comprehension" as const, size: undefined };
    }
  };
  const [chosenSize, setEpisodeSize] = useState(() => defaults().size);
  const episodeSize = chosenSize ?? 10;
  const [direction, setDirection] = useState(() => defaults().mode);
  useEffect(() => {
    const settings = defaults();
    setEpisodeSize(settings.size);
    setDirection(settings.mode);
    if (settings.size !== undefined) return;
    // Allow browsing immediately. Bound the wait to start a set as in mixed
    // review, without overriding a local selection made while loading.
    let active = true;
    const check = guardAccount(api);
    const settle = (size = 10) => {
      if (active) setEpisodeSize((local) => local ?? size);
    };
    const timeout = window.setTimeout(settle, 1800);
    void api
      .getSettings("flashcards")
      .then(({ settings }) => {
        check();
        settle(roamingReviewSize(settings.review?.value));
      })
      .catch(() => settle())
      .finally(() => window.clearTimeout(timeout));
    return () => {
      active = false;
      window.clearTimeout(timeout);
    };
  }, [lang]);
  const speaking = useRef(false);
  const [cardDisplay, setCardDisplay] = useState(readCardDisplay);
  const ankiKnowledge = useAnkiKnowledgeStatus();
  const [now, setNow] = useState(Date.now);

  const [items, setItems] = useState<WatchReviewItem[]>([]);
  const [show, setShow] = useState<string | undefined>(initialShow);
  const [preferencesOpen, setPreferencesOpen] = useState(false);
  const subtitlePreferences = subtitles.useSubtitleReviewPreferences({
    episode: true,
    enabled: preferencesOpen,
  });
  const [error, setError] = useState("");
  const [revealed, setRevealed] = useState(false);
  const promptAudio = useRef<"waiting" | "played" | "skipped">("waiting");
  const [actionBusy, setBusy] = useState(false);
  const busy = actionBusy || subtitlePreferences.saving;
  const [lastKnown, setLastKnown] = useState<WatchReviewItem>();
  const [knownPending, setKnownPending] = useState<string>();
  const busyRef = useRef(false);
  const ratingVersion = useRef(0);
  busyRef.current = busy;
  const [session, setSession] = useState<WatchingEpisodeSet | null>(null);
  const [completed, setCompleted] = useState<string[]>([]);
  useEffect(() => {
    if (!session && !show) return;
    const back = (event: Event) => {
      if (event.defaultPrevented) return;
      event.preventDefault();
      if (!busyRef.current) {
        if (session) void leaveSession();
        else setShow(undefined);
      }
    };
    window.addEventListener("savi:native-back", back);
    return () => window.removeEventListener("savi:native-back", back);
  }, [session, show]);
  const [sessionReviewed, setSessionReviewed] = useState(0);
  const [sessionAgain, setSessionAgain] = useState(0);
  const [sessionSkipped, setSessionSkipped] = useState(0);
  const [sessionKnown, setSessionKnown] = useState(0);
  const [audioState, setAudioState] = useState<WatchingAudioState>("idle");
  const audioRevoke = useRef<(() => void) | undefined>(undefined);
  const pendingAction = useRef<{
    item: string;
    rating: string;
    id: string;
  } | null>(null);
  const reviewCard = useRef<HTMLElement | null>(null);
  const practicePanel = useRef<HTMLElement | null>(null);
  const [translation, setTranslation] = useState<WatchingTranslation>(null);
  const [audioMessage, setAudioMessage] = useState("");
  const requestGeneration = useRef(0);
  const playGeneration = useRef(0);
  const player = useRef<HTMLAudioElement | null>(null);
  const alive = useRef(true);
  const {
    revision,
    legacyItems,
    pageLifetime,
    fetchPage,
    refreshAfterAdding,
    openLegacy,
  } = useWatchingReviewShelf(downloadForSession, alive, setError);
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
      !isUncommittedBookmark(i) &&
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
  const production =
    direction === "production" &&
    item?.learningKind !== "listening" &&
    Boolean(item?.meaning.trim() && item.focus.trim());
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
    setSessionKnown(0);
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
    if (!item) return;
    ratingVersion.current++;
    setNow(Date.now());
    rememberTargets(queue.currentOwner(), item, added);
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
  const held = useRef<ReturnType<typeof episodeRating> | null>(null);
  const [gradeAction, setGradeAction] = useState<"undo" | "retry">();
  const showingAnswer = useRef<{ id: string; heard: boolean } | undefined>(
    undefined,
  );
  const commit = useCallback(async () => {
    const pending = held.current;
    if (!pending) return;
    const updated = await pending.save().catch((error) => {
      if (pending === held.current && !pending.canUndo())
        setGradeAction("retry");
      throw error;
    });
    if (pending !== held.current || !pending.current()) return;
    held.current = null;
    setGradeAction(undefined);
    if (!updated) {
      setError("Rating saved on this device. Sync when connected.");
      return;
    }
    if (legacyItems.current)
      legacyItems.current = legacyItems.current.map((i) =>
        i.id === updated.id ? updated : i,
      );
    setItems((old) => old.map((i) => (i.id === updated.id ? updated : i)));
  }, []);
  useEffect(() => {
    const persist = () => {
      const pending = held.current;
      if (!pending) return;
      held.current = null;
      setGradeAction(undefined);
      void pending.save(true).catch(() => {
        if (pending.current() && alive.current) {
          held.current = pending;
          setGradeAction(pending.canUndo() ? "undo" : "retry");
          setError("Couldn’t confirm your last rating.");
        }
      });
    };
    window.addEventListener("pagehide", persist);
    return () => {
      window.removeEventListener("pagehide", persist);
      persist();
    };
  }, [lang]);
  function undoGrade() {
    const pending = held.current;
    if (!pending?.current() || !pending.canUndo() || busyRef.current) return;
    held.current = null;
    setGradeAction(undefined);
    showingAnswer.current = { id: pending.target.id, heard: pending.heard };
    setCompleted((ids) => ids.filter((id) => id !== pending.target.id));
    setSessionReviewed((n) => n - 1);
    if (pending.grade === 1) setSessionAgain((n) => n - 1);
    setError("");
  }
  async function afterCommit(next: () => void) {
    if (busyRef.current) return;
    const current = guardAccount(api);
    busyRef.current = true;
    setBusy(true);
    setError("");
    try {
      await commit();
      current();
      if (alive.current) next();
    } catch {
      setError(
        held.current?.canUndo()
          ? "Couldn’t save that grade. Retry or undo it."
          : "Couldn’t confirm your last rating. Retry to check it.",
      );
    } finally {
      busyRef.current = false;
      if (alive.current) setBusy(false);
    }
  }
  function leaveSession() {
    return afterCommit(() => setSession(null));
  }
  function gradeCard(grade: number) {
    if (!item || !revealed || item.dismissed) return;
    void afterCommit(() => {
      held.current = episodeRating(item, grade, {
        production,
        heard: promptAudio.current === "played",
      });
      ratingVersion.current++;
      finishItem(item.id);
      setSessionReviewed((n) => n + 1);
      if (grade === 1) setSessionAgain((n) => n + 1);
      setGradeAction("undo");
      player.current?.pause();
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
    const restored =
      item && showingAnswer.current?.id === item.id
        ? showingAnswer.current
        : undefined;
    setRevealed(!!restored);
    // A correction belongs to the original prompt. Replaying the answer
    // must not count as hearing a prompt that was skipped.
    promptAudio.current = restored
      ? restored.heard
        ? "played"
        : "skipped"
      : "waiting";
    showingAnswer.current = undefined;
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
  const play = useWatchingReviewPlayback({
    item,
    session,
    revealed,
    production,
    promptAudio,
    busyRef,
    canUndoGrade: () => !!held.current?.canUndo(),
    undoGrade,
    gradeCard,
    reveal,
    audioState,
    speaking,
    playGeneration,
    setAudioState,
    setAudioMessage,
    player,
    alive,
    audioRevoke,
  });

  async function rate(rating: string, correction?: WatchReviewItem) {
    const target = correction ?? item;
    if (!target || busyRef.current) return;
    const checkAccount = guardAccount(api);
    const owner = queue.currentOwner();
    busyRef.current = true;
    ratingVersion.current++;
    if (rating === "already_known") setKnownPending(target.id);
    setBusy(true);
    setError("");
    try {
      if (held.current) await commit();
      checkAccount();
      if (
        pendingAction.current?.item !== target.id ||
        pendingAction.current.rating !== rating
      )
        pendingAction.current = {
          item: target.id,
          rating,
          id: crypto.randomUUID(),
        };
      const actionId = pendingAction.current.id;
      const progress = studyProgress();
      const updated = await watchReviewRequest<WatchReviewItem>(
        `/${encodeURIComponent(target.id)}`,
        "PUT",
        { rating, actionId },
      );
      checkAccount();
      progress.confirm(updated);
      episodeContact(owner, target, rating, actionId);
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
      if (rating === "undo_known") {
        setLastKnown(undefined);
        setCompleted((old) => old.filter((id) => id !== target.id));
        if (session?.ids.includes(target.id))
          setSessionKnown((count) => Math.max(0, count - 1));
        return;
      }
      if (rating === "already_known") {
        setLastKnown(updated);
        finishItem(target.id);
        setSessionKnown((count) => count + 1);
        player.current?.pause();
        return;
      }
      if (!["admit", "listening", "restore"].includes(rating)) {
        finishItem(target.id);
        setSessionSkipped((count) => count + 1);
      }
      player.current?.pause();
    } catch (e) {
      setError(String(e));
    } finally {
      busyRef.current = false;
      setKnownPending(undefined);
      setBusy(false);
    }
  }
  async function reveal() {
    if (!item) return;
    const generation = requestGeneration.current;
    if (promptAudio.current === "waiting") promptAudio.current = "skipped";
    if (!revealed && playAfterReveal()) void play(true, true);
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
  return {
    lang,
    episodeSize,
    loadingSize: chosenSize === undefined,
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
    shelf: {
      revision,
      fetchPage,
      openLegacy,
      legacyItems,
      refreshAfterAdding,
      startEpisode,
    },
    preferences: {
      direction,
      setDirection,
      preferencesOpen,
      setPreferencesOpen,
      subtitlePreferences,
      ankiKnowledge,
      cardDisplay,
      setCardDisplay,
    },
    practice: {
      practicePanel,
      reviewCard,
      production,
      gradeCard,
      revealed,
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
    },
    progress: {
      sessionReviewed,
      sessionAgain,
      sessionSkipped,
      sessionKnown,
      setCompleted,
      setSessionSkipped,
    },
  };
}
