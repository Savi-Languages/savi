import { drainVocabularyRetirements } from "./lib/reviewRetirement";
import { useEffect, useMemo } from "react";
import {
  resetAnkiKnowledgeStatus,
  startAnkiKnowledgeSync,
} from "./lib/ankiKnowledge";
import { useAppLang } from "./lib/appLang";
import { resetAudioSync } from "./lib/audioSyncSettings";
import type { LibraryEpisode } from "./lib/driveLibrary";
import {
  buildContinuousPlaybackQueue,
  continuousShowKey,
  currentShowPlaybackQueue,
  nextContinuousEpisode,
} from "./lib/continuousPlaybackQueue";
import { resetTranscriptSync } from "./lib/transcriptSyncSettings";
import { drainSoon, drive } from "./lib/instances";
import {
  episodeNeighbors,
  goBack,
  isEpisodeView,
  isReadingDocument,
  navigate,
  routeToPath,
  useRoute,
} from "./lib/navigation";
import { episodeLabel } from "./lib/episodeDisplay";
import {
  clearNowPlaying,
  setNowPlaying,
  useNowPlaying,
} from "./lib/nowPlaying";
import { ShowLibraryProvider, useShowLibrary } from "./lib/showLibrary";
import AppShell from "./views/AppShell";
import EpisodeList from "./views/EpisodeList";
import EpisodeResolver from "./views/EpisodeResolver";
import MediaPage from "./views/MediaPage";
import PlayerView from "./views/PlayerView";
import RelistenPage from "./views/RelistenPage";
import ReviewPage from "./views/ReviewPage";
import ReadingShowsPage from "./views/ReadingShowsPage";
import ReadingPage from "./views/ReadingPage";
import ReaderView from "./views/ReaderView";
import SettingsPage from "./views/SettingsPage";
import StatsPage from "./views/StatsPage";
import SynthesisView from "./views/SynthesisView";
import TakesView from "./views/TakesView";

interface Props {
  /** Stable Supabase user id used to isolate current audio on this device. */
  accountId: string;
  mobileCapture?: import("react").ReactNode;
  mobile?: boolean;
  onSignOut?(): void;
  openExternal?(url: string): void;
}

function AppContent({
  accountId,
  onSignOut,
  openExternal,
  mobile,
  mobileCapture,
}: Props) {
  const route = useRoute();
  const lang = useAppLang();
  const persistedOwner = useNowPlaying(accountId);
  const library = useShowLibrary();
  const continuousQueue = useMemo(
    () => buildContinuousPlaybackQueue(library.episodes),
    [library.episodes],
  );

  useEffect(() => {
    void drainVocabularyRetirements(true).catch(() => {});
    drainSoon();
    const onOnline = () => drainSoon();
    window.addEventListener("online", onOnline);
    const retry = window.setInterval(drainSoon, 30_000);
    return () => {
      window.removeEventListener("online", onOnline);
      window.clearInterval(retry);
    };
  }, [accountId]);

  useEffect(() => startAnkiKnowledgeSync(lang), [lang]);

  // The audio descriptor is account-scoped and deliberately survives this
  // unmount. The player's own cleanup pauses it and saves the exact position;
  // signing back into the same account restores the paused mini player.
  // The ROUTE is reset by AuthGate on an actual sign-out, not here: App also
  // unmounts for a consent re-check or a StrictMode remount, and resetting on
  // those threw away the URL the listener was on.
  useEffect(() => {
    return () => {
      drive.clearToken();
      resetAnkiKnowledgeStatus();
      resetAudioSync();
      resetTranscriptSync();
    };
  }, []);

  const routeEpisode = isEpisodeView(route) ? route : null;
  const routeWantsPlayer =
    routeEpisode !== null &&
    (routeEpisode.view === "player" || routeEpisode.view === "synthesis");
  const routeOwner =
    routeWantsPlayer && routeEpisode
      ? {
          episode: routeEpisode.episode,
          showKey: routeEpisode.showKey,
          episodeQueue: routeEpisode.episodeQueue,
          autoPlay: routeEpisode.autoPlay,
        }
      : null;

  // A player route replaces the current audio immediately. Everywhere else,
  // including the landing page after a fresh launch, the durable owner wins.
  const ownerSnapshot = routeOwner ?? persistedOwner;
  const refreshedEpisode =
    ownerSnapshot === null
      ? undefined
      : continuousQueue.find(
          (candidate) =>
            candidate.id === ownerSnapshot.episode.id &&
            candidate.source === ownerSnapshot.episode.source,
        );
  // Keep the player identity stable while taking current metadata from the
  // library. This updates stale saved durations without remounting playback.
  const candidateEpisode = refreshedEpisode ?? ownerSnapshot?.episode;
  const episodeContent = JSON.stringify(candidateEpisode);
  const stableEpisode = useMemo(() => candidateEpisode, [episodeContent]);
  const owner =
    ownerSnapshot === null
      ? null
      : refreshedEpisode === undefined
        ? ownerSnapshot
        : { ...ownerSnapshot, episode: stableEpisode! };
  useEffect(() => {
    if (!routeOwner) return;
    setNowPlaying(accountId, routeOwner.episode, {
      showKey: routeOwner.showKey,
      episodeQueue: routeOwner.episodeQueue,
      autoPlay: routeOwner.autoPlay,
    });
  }, [
    accountId,
    routeOwner?.episode,
    routeOwner?.showKey,
    routeOwner?.episodeQueue,
    routeOwner?.autoPlay,
  ]);

  const ownerOnScreen =
    owner !== null &&
    routeOwner !== null &&
    routeOwner.episode.id === owner.episode.id &&
    routeOwner.episode.source === owner.episode.source;
  const readingDocumentOnScreen = isReadingDocument(route);
  const fullBleed = routeEpisode !== null || readingDocumentOnScreen;
  const shellVisible = routeEpisode === null && !readingDocumentOnScreen;

  const libraryContainsOwner =
    owner !== null &&
    continuousQueue.some(
      (candidate) =>
        candidate.id === owner.episode.id &&
        candidate.source === owner.episode.source,
    );
  const ownerQueue =
    owner === null
      ? []
      : libraryContainsOwner
        ? continuousQueue
        : (owner.episodeQueue ?? []);
  const ownerShowKey =
    owner === null
      ? undefined
      : libraryContainsOwner
        ? continuousShowKey(continuousQueue, owner.episode)
        : owner.showKey;
  const nextEpisode =
    owner === null
      ? undefined
      : nextContinuousEpisode(ownerQueue, owner.episode);
  const nextShowKey =
    nextEpisode === undefined
      ? undefined
      : continuousShowKey(ownerQueue, nextEpisode);
  const repeatsCurrent =
    owner !== null &&
    nextEpisode !== undefined &&
    nextEpisode.id === owner.episode.id &&
    nextEpisode.source === owner.episode.source;
  const ownerShowQueue =
    owner === null ? [] : currentShowPlaybackQueue(ownerQueue, owner.episode);
  const ownerNeighbors =
    owner === null ? null : episodeNeighbors(ownerShowQueue, owner.episode);

  const openNeighbor = (episode: LibraryEpisode) => {
    const showKey = continuousShowKey(ownerQueue, episode);
    const options = { showKey, episodeQueue: ownerQueue };
    setNowPlaying(accountId, episode, options);
    navigate({ page: "relisten", episode, view: "player", ...options });
  };

  // An older saved player may carry only its original show's queue. As soon
  // as the library is available, upgrade it to the full circular queue so a
  // background completion never reaches a stale end-of-show boundary.
  useEffect(() => {
    if (owner === null || !libraryContainsOwner) return;
    setNowPlaying(accountId, owner.episode, {
      showKey: ownerShowKey,
      episodeQueue: ownerQueue,
      autoPlay: owner.autoPlay,
    });
  }, [
    accountId,
    owner?.episode,
    owner?.autoPlay,
    libraryContainsOwner,
    ownerShowKey,
    ownerQueue,
  ]);

  const player = owner !== null && (
    <PlayerView
      key={`${owner.episode.source}:${owner.episode.id}`}
      episode={owner.episode}
      accountId={accountId}
      autoPlay={owner.autoPlay === true}
      minimized={!ownerOnScreen}
      hideCompactControls={readingDocumentOnScreen}
      withSidebar={shellVisible}
      onBack={goBack}
      onExpand={() =>
        navigate({
          page: "relisten",
          episode: owner.episode,
          view: "player",
          showKey: ownerShowKey,
          episodeQueue: ownerQueue,
        })
      }
      onDismiss={() => clearNowPlaying(accountId)}
      onSynthesis={() =>
        navigate({
          page: "relisten",
          episode: owner.episode,
          view: "synthesis",
          showKey: ownerShowKey,
          episodeQueue: ownerQueue,
        })
      }
      onTakes={() =>
        navigate({
          page: "relisten",
          episode: owner.episode,
          view: "takes",
          showKey: ownerShowKey,
          episodeQueue: ownerQueue,
        })
      }
      episodeNavigation={
        ownerNeighbors && ownerNeighbors.total > 1
          ? {
              position: ownerNeighbors.index + 1,
              total: ownerNeighbors.total,
              previous: ownerNeighbors.previous
                ? {
                    label: episodeLabel(ownerNeighbors.previous),
                    open: () => openNeighbor(ownerNeighbors.previous!),
                  }
                : undefined,
              next: ownerNeighbors.next
                ? {
                    label: episodeLabel(ownerNeighbors.next),
                    open: () => openNeighbor(ownerNeighbors.next!),
                  }
                : undefined,
            }
          : undefined
      }
      repeatOnEnded={repeatsCurrent}
      nextEpisode={!repeatsCurrent ? nextEpisode : undefined}
      onEnded={
        nextEpisode && !repeatsCurrent
          ? () => {
              const options = {
                showKey: nextShowKey,
                episodeQueue: ownerQueue,
                autoPlay: true,
              };
              setNowPlaying(accountId, nextEpisode, options);
              if (ownerOnScreen) {
                navigate({
                  page: "relisten",
                  episode: nextEpisode,
                  view: "player",
                  ...options,
                });
              }
            }
          : undefined
      }
    />
  );

  return (
    <div
      className={fullBleed ? "app" : "app-shell-host"}
      style={fullBleed ? undefined : { display: "contents" }}
    >
      <AppShell route={route} fullBleed={!shellVisible} nowPlaying={player}>
        {/* A show or episode URL whose data isn't loaded yet (a reload /
            restored tab). Keyed by the URL, so a pending "missing" fallback
            timer for one can never fire against another after a quick
            popstate. Rendered in place, not returned early: the persistent
            player must stay mounted. */}
        {route.page === "relisten" &&
          ("pendingEpisode" in route || "pendingShow" in route) && (
            <EpisodeResolver key={routeToPath(route)} pending={route} />
          )}
        {route.page === "relisten" &&
          !("pendingEpisode" in route || "pendingShow" in route) &&
          ("showKey" in route ? (
            <EpisodeList
              showKey={route.showKey}
              onBack={goBack}
              onOpen={(episode, episodeQueue) =>
                navigate({
                  page: "relisten",
                  episode,
                  view: "player",
                  showKey: route.showKey,
                  episodeQueue,
                })
              }
              onOpenTakes={(episode) =>
                navigate({
                  page: "relisten",
                  episode,
                  view: "takes",
                  showKey: route.showKey,
                })
              }
            />
          ) : (
            <RelistenPage
              onOpenShow={(showKey) => navigate({ page: "relisten", showKey })}
            />
          ))}

        {route.page === "reading" &&
          (route.shows ? (
            <ReadingShowsPage showKey={route.showKey} />
          ) : (
            <ReadingPage />
          ))}
        {route.page === "review" && <ReviewPage />}
        {route.page === "media" && <MediaPage tab={route.tab ?? "shows"} />}
        {route.page === "stats" && (
          <StatsPage tab={route.tab ?? "time"} browse={route.browse} />
        )}
        {route.page === "settings" && (
          <SettingsPage
            mobileCapture={mobileCapture}
            mobile={mobile}
            onSignOut={onSignOut}
            openExternal={openExternal}
          />
        )}
      </AppShell>

      {routeEpisode?.view === "synthesis" && (
        <SynthesisView episode={routeEpisode.episode} onBack={goBack} />
      )}
      {routeEpisode?.view === "takes" && (
        <TakesView episode={routeEpisode.episode} onBack={goBack} />
      )}
      {route.page === "reading" && route.bookId && (
        <ReaderView key={route.bookId} id={route.bookId} onBack={goBack} />
      )}
    </div>
  );
}

export default function App(props: Props) {
  return (
    <ShowLibraryProvider>
      <AppContent {...props} />
    </ShowLibraryProvider>
  );
}
