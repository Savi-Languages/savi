import { useEffect, useMemo, useState } from "react";
import {
  resetAnkiKnowledgeStatus,
  startAnkiKnowledgeSync,
} from "./lib/ankiKnowledge";
import { useAppLang } from "./lib/appLang";
import { resetAudioSync } from "./lib/audioSyncSettings";
import { resetTranscriptSync } from "./lib/transcriptSyncSettings";
import { drainSoon, drive } from "./lib/instances";
import {
  goBack,
  isEpisodeView,
  navigate,
  routeToPath,
  useRoute,
} from "./lib/navigation";
import AppShell from "./views/AppShell";
import EpisodeList from "./views/EpisodeList";
import EpisodeResolver from "./views/EpisodeResolver";
import MediaPage from "./views/MediaPage";
import PlayerView from "./views/PlayerView";
import RelistenPage from "./views/RelistenPage";
import ReviewPage from "./views/ReviewPage";
import ReadingShowsPage from "./views/ReadingShowsPage";
import ReadingPage, { useReadingLibraryState } from "./views/ReadingPage";
import ReaderView from "./views/ReaderView";
import SettingsPage from "./views/SettingsPage";
import StatsPage from "./views/StatsPage";
import SynthesisView from "./views/SynthesisView";
import TakesView from "./views/TakesView";

interface Props {
  mobileCapture?: import("react").ReactNode;
  mobile?: boolean;
  /** Optional sign-out action, surfaced on the settings page (hosts pass it;
   *  the standalone dev entry omits it). */
  onSignOut?(): void;
  /** Open a URL in the system browser (Drive OAuth consent). Desktop passes the
   *  Tauri opener; web omits it and the page falls back to window.open. */
  openExternal?(url: string): void;
}

export default function App({
  onSignOut,
  openExternal,
  mobile,
  mobileCapture,
}: Props = {}) {
  const route = useRoute();
  const lang = useAppLang();
  const scrollPositions = useMemo(() => new Map<string, number>(), [lang]);
  const relistenSearch = useState("");
  const readingShowSearch = useState("");
  const readingLibrary = useReadingLibraryState(route.page === "reading");

  // Drain anything queued from a previous offline session, and again
  // whenever connectivity returns.
  useEffect(() => {
    drainSoon();
    const onOnline = () => drainSoon();
    window.addEventListener("online", onOnline);
    return () => window.removeEventListener("online", onOnline);
  }, []);

  // Desktop-only in practice: daemonApi has no configured base URL on web.
  // Read AnkiConnect locally, upload only a compact study-evidence snapshot,
  // and retry after Anki or connectivity becomes available.
  useEffect(() => startAnkiKnowledgeSync(lang), [lang]);

  // The roaming audio-sync setting is loaded by <AuthGate> right after it sets
  // the auth token (loading here would race the token — see AuthGate). On
  // unmount (sign-out) drop the in-memory Drive token and reset the cached
  // setting. The cloud row survives, so signing back in restores the setting.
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

  // A show or episode URL whose data isn't loaded yet (a reload / restored
  // tab). Keyed by the URL, so a pending "missing" fallback timer for one can
  // never fire against another after a quick popstate.
  if (
    route.page === "relisten" &&
    ("pendingEpisode" in route || "pendingShow" in route)
  ) {
    return <EpisodeResolver key={routeToPath(route)} pending={route} />;
  }

  // Episode drill-downs are full-bleed: they own the viewport, their own back
  // affordance, and (for the player) a media session. Rendering them outside
  // the shell is what lets these pre-SV-22 views stay untouched.
  if (isEpisodeView(route)) {
    const { episode, view, showKey, episodeQueue, autoPlay } = route;
    const currentQueueIndex =
      episodeQueue?.findIndex(
        (candidate) =>
          candidate.id === episode.id && candidate.source === episode.source,
      ) ?? -1;
    const nextEpisode =
      currentQueueIndex >= 0
        ? episodeQueue?.[currentQueueIndex + 1]
        : undefined;
    return (
      <div className="app">
        {/* The player stays mounted underneath the synthesis overlay so audio
            keeps playing while the report is open. */}
        {(view === "player" || view === "synthesis") && (
          <PlayerView
            key={episode.id}
            episode={episode}
            covered={view === "synthesis"}
            autoPlay={autoPlay}
            onBack={goBack}
            onSynthesis={() =>
              navigate({
                page: "relisten",
                episode,
                view: "synthesis",
                showKey,
                episodeQueue,
              })
            }
            onTakes={() =>
              navigate({
                page: "relisten",
                episode,
                view: "takes",
                showKey,
                episodeQueue,
              })
            }
            onEnded={
              nextEpisode
                ? () =>
                    navigate({
                      page: "relisten",
                      episode: nextEpisode,
                      view: "player",
                      showKey,
                      episodeQueue,
                      autoPlay: true,
                    })
                : undefined
            }
          />
        )}
        {view === "synthesis" && (
          <SynthesisView
            key={episode.captureId ?? episode.id}
            episode={episode}
            onBack={goBack}
          />
        )}
        {view === "takes" && <TakesView episode={episode} onBack={goBack} />}
      </div>
    );
  }

  if (route.page === "reading" && route.bookId)
    return (
      <ReaderView
        key={route.bookId}
        id={route.bookId}
        fromShow={!!(route.showKey || route.pendingShow)}
        onBack={goBack}
      />
    );

  return (
    // Remount the shell when its top-level destination changes. WKWebView can
    // otherwise retain the previous button's painted selected state while the
    // destination content has already changed.
    <AppShell key={route.page} route={route} scrollPositions={scrollPositions}>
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
            search={relistenSearch}
            onOpenShow={(showKey) => navigate({ page: "relisten", showKey })}
          />
        ))}

      {route.page === "reading" &&
        (route.shows ? (
          <ReadingShowsPage
            showKey={route.showKey}
            pendingShow={route.pendingShow}
            search={readingShowSearch}
          />
        ) : (
          <ReadingPage {...readingLibrary} />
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
  );
}
