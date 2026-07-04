import { useEffect, useState } from "react";
import { drainSoon } from "./lib/instances";
import type { EpisodeSummary } from "./lib/types";
import EpisodeList from "./views/EpisodeList";
import PlayerView from "./views/PlayerView";
import SettingsDrawer from "./views/SettingsDrawer";
import SynthesisView from "./views/SynthesisView";
import TakesView from "./views/TakesView";
import WordsView from "./views/WordsView";

type Route =
  | { view: "list" }
  | { view: "words" }
  | { view: "player"; episode: EpisodeSummary }
  | { view: "synthesis"; episode: EpisodeSummary }
  | { view: "takes"; episode: EpisodeSummary };

interface Props {
  /** Optional sign-out action, surfaced in the settings drawer (hosts pass it;
   *  the standalone dev entry omits it). */
  onSignOut?(): void;
}

export default function App({ onSignOut }: Props = {}) {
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

  return (
    <div className="app">
      {route.view === "list" && (
        <EpisodeList
          onOpen={(episode) => setRoute({ view: "player", episode })}
          onOpenTakes={(episode) => setRoute({ view: "takes", episode })}
          onOpenWords={() => setRoute({ view: "words" })}
          onOpenSettings={() => setSettingsOpen(true)}
        />
      )}

      {route.view === "words" && <WordsView onBack={() => setRoute({ view: "list" })} />}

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
      />
    </div>
  );
}
