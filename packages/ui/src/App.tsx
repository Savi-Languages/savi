import { useEffect, useState } from "react";
import { resetAudioSync } from "./lib/audioSyncSettings";
import type { LibraryEpisode } from "./lib/driveLibrary";
import { drainSoon, drive } from "./lib/instances";
import EpisodeList from "./views/EpisodeList";
import PlayerView from "./views/PlayerView";
import ReviewView from "./views/ReviewView";
import SettingsDrawer from "./views/SettingsDrawer";
import SynthesisView from "./views/SynthesisView";
import TakesView from "./views/TakesView";
import WordsView from "./views/WordsView";

type Route =
  | { view: "list" }
  | { view: "words" }
  | { view: "review" }
  | { view: "player"; episode: LibraryEpisode }
  | { view: "synthesis"; episode: LibraryEpisode }
  | { view: "takes"; episode: LibraryEpisode };

interface Props {
  /** Optional sign-out action, surfaced in the settings drawer (hosts pass it;
   *  the standalone dev entry omits it). */
  onSignOut?(): void;
  /** Open a URL in the system browser (Drive OAuth consent). Desktop passes the
   *  Tauri opener; web omits it and the drawer falls back to window.open. */
  openExternal?(url: string): void;
}

export default function App({ onSignOut, openExternal }: Props = {}) {
  const [route, setRoute] = useState<Route>({ view: "list" });
  const [settingsOpen, setSettingsOpen] = useState(false);

  // Drain anything queued from a previous offline session, and again
  // whenever connectivity returns.
  useEffect(() => {
    drainSoon();
    const onOnline = () => drainSoon();
    window.addEventListener("online", onOnline);
    return () => window.removeEventListener("online", onOnline);
  }, []);

  // The roaming audio-sync setting is loaded by <AuthGate> right after it sets
  // the auth token (loading here would race the token — see AuthGate). On
  // unmount (sign-out) drop the in-memory Drive token and reset the cached
  // setting; the cloud row survives, so signing back in restores it.
  useEffect(() => {
    return () => {
      drive.clearToken();
      resetAudioSync();
    };
  }, []);

  return (
    <div className="app">
      {route.view === "list" && (
        <EpisodeList
          onOpen={(episode) => setRoute({ view: "player", episode })}
          onOpenTakes={(episode) => setRoute({ view: "takes", episode })}
          onOpenWords={() => setRoute({ view: "words" })}
          onOpenReview={() => setRoute({ view: "review" })}
          onOpenSettings={() => setSettingsOpen(true)}
        />
      )}

      {route.view === "words" && <WordsView onBack={() => setRoute({ view: "list" })} />}

      {route.view === "review" && <ReviewView onBack={() => setRoute({ view: "list" })} />}

      {/* The player stays mounted underneath the synthesis overlay so audio
          keeps playing while the report is open. */}
      {(route.view === "player" || route.view === "synthesis") && (
        <PlayerView
          key={route.episode.id}
          episode={route.episode}
          onBack={() => setRoute({ view: "list" })}
          onSynthesis={() => setRoute({ view: "synthesis", episode: route.episode })}
          onTakes={() => setRoute({ view: "takes", episode: route.episode })}
        />
      )}

      {route.view === "synthesis" && (
        <SynthesisView
          episode={route.episode}
          onBack={() => setRoute({ view: "player", episode: route.episode })}
        />
      )}

      {route.view === "takes" && (
        <TakesView episode={route.episode} onBack={() => setRoute({ view: "list" })} />
      )}

      <SettingsDrawer
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        onSignOut={onSignOut}
        openExternal={openExternal}
      />
    </div>
  );
}
