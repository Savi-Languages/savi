import { useEffect } from "react";
import {
  resetAnkiKnowledgeStatus,
  startAnkiKnowledgeSync,
} from "./lib/ankiKnowledge";
import { useAppLang } from "./lib/appLang";
import { resetAudioSync } from "./lib/audioSyncSettings";
import { resetTranscriptSync } from "./lib/transcriptSyncSettings";
import { drainSoon, drive } from "./lib/instances";
import { goBack, isEpisodeView, navigate, resetRoute, useRoute } from "./lib/navigation";
import { clearNowPlaying, setNowPlaying, useNowPlaying } from "./lib/nowPlaying";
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

export default function App({
  accountId,
  onSignOut,
  openExternal,
  mobile,
  mobileCapture,
}: Props) {
  const route = useRoute();
  const lang = useAppLang();
  const persistedOwner = useNowPlaying(accountId);

  useEffect(() => {
    drainSoon();
    const onOnline = () => drainSoon();
    window.addEventListener("online", onOnline);
    return () => window.removeEventListener("online", onOnline);
  }, []);

  useEffect(() => startAnkiKnowledgeSync(lang), [lang]);

  // The audio descriptor is account-scoped and deliberately survives this
  // unmount. The player's own cleanup pauses it and saves the exact position;
  // signing back into the same account restores the paused mini player.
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
  const routeOwner = routeWantsPlayer && routeEpisode
    ? {
        episode: routeEpisode.episode,
        showKey: routeEpisode.showKey,
        episodeQueue: routeEpisode.episodeQueue,
        autoPlay: routeEpisode.autoPlay,
      }
    : null;

  // A player route replaces the current audio immediately. Everywhere else,
  // including the landing page after a fresh launch, the durable owner wins.
  const owner = routeOwner ?? persistedOwner;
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
  const fullBleed = routeEpisode !== null || (route.page === "reading" && Boolean(route.bookId));
  const shellVisible = routeEpisode === null && !(route.page === "reading" && route.bookId);

  const ownerQueueIndex = owner?.episodeQueue?.findIndex((candidate) =>
    candidate.id === owner.episode.id && candidate.source === owner.episode.source,
  ) ?? -1;
  const nextEpisode = ownerQueueIndex >= 0
    ? owner?.episodeQueue?.[ownerQueueIndex + 1]
    : undefined;

  const player = owner !== null && (
    <PlayerView
      key={`${owner.episode.source}:${owner.episode.id}`}
      episode={owner.episode}
      autoPlay={owner.autoPlay === true}
      minimized={!ownerOnScreen}
      withSidebar={shellVisible}
      onBack={goBack}
      onExpand={() =>
        navigate({
          page: "relisten",
          episode: owner.episode,
          view: "player",
          showKey: owner.showKey,
          episodeQueue: owner.episodeQueue,
        })
      }
      onDismiss={() => clearNowPlaying(accountId)}
      onSynthesis={() =>
        navigate({
          page: "relisten",
          episode: owner.episode,
          view: "synthesis",
          showKey: owner.showKey,
          episodeQueue: owner.episodeQueue,
        })
      }
      onTakes={() =>
        navigate({
          page: "relisten",
          episode: owner.episode,
          view: "takes",
          showKey: owner.showKey,
          episodeQueue: owner.episodeQueue,
        })
      }
      onEnded={nextEpisode ? () => {
        const options = {
          showKey: owner.showKey,
          episodeQueue: owner.episodeQueue,
          autoPlay: true,
        };
        setNowPlaying(accountId, nextEpisode, options);
        if (ownerOnScreen) {
          navigate({ page: "relisten", episode: nextEpisode, view: "player", ...options });
        }
      } : undefined}
    />
  );

  return (
    <div
      className={fullBleed ? "app" : undefined}
      style={fullBleed ? undefined : { display: "contents" }}
    >
      {player}

      {routeEpisode?.view === "synthesis" && (
        <SynthesisView episode={routeEpisode.episode} onBack={goBack} />
      )}
      {routeEpisode?.view === "takes" && (
        <TakesView episode={routeEpisode.episode} onBack={goBack} />
      )}
      {route.page === "reading" && route.bookId && (
        <ReaderView key={route.bookId} id={route.bookId} onBack={goBack} />
      )}

      {shellVisible && (
        <AppShell key={route.page} route={route}>
          {route.page === "relisten" &&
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
                  navigate({ page: "relisten", episode, view: "takes", showKey: route.showKey })
                }
              />
            ) : (
              <RelistenPage onOpenShow={(showKey) => navigate({ page: "relisten", showKey })} />
            ))}

          {route.page === "reading" &&
            (route.shows ? <ReadingShowsPage showKey={route.showKey} /> : <ReadingPage />)}
          {route.page === "review" && <ReviewPage />}
          {route.page === "media" && <MediaPage tab={route.tab ?? "shows"} />}
          {route.page === "stats" && <StatsPage tab={route.tab ?? "time"} browse={route.browse} />}
          {route.page === "settings" && (
            <SettingsPage
              mobileCapture={mobileCapture}
              mobile={mobile}
              onSignOut={onSignOut}
              openExternal={openExternal}
            />
          )}
        </AppShell>
      )}
    </div>
  );
}
