// The episode a URL names, before the library is loaded (0.76.4).
//
// A reload, a restored tab (Chrome on Android discards backgrounded tabs and
// reloads them on return), or history forward lands on an episode URL with
// only the episode's id. Load the library, find it, and swap in the real
// route — replacing, not pushing, so history doesn't grow. An episode that is
// gone (deleted, another account's, a different device's local capture)
// falls back to its show, or the shows grid.

import { useEffect, useState } from "react";
import { immersionLibrary } from "../lib/immersion";
import { useAudioSyncLoaded, useAudioSyncLoadFailed } from "../lib/audioSyncSettings";
import { backTarget, navigate, type PendingEpisode } from "../lib/navigation";
import { resolvePendingEpisode } from "../lib/episodeRoute";

interface Props {
  pending: PendingEpisode;
}

export default function EpisodeResolver({ pending }: Props) {
  // Drive episodes only list once the roaming audio-sync setting is in (the
  // auth gate loads it after the token); listing before that would miss every
  // synced episode — on the phone, all of them.
  const syncLoaded = useAudioSyncLoaded();
  const syncFailed = useAudioSyncLoadFailed();
  const ready = syncLoaded || syncFailed;
  // Why the episode can't be opened: gone from the library, or the library
  // itself couldn't be listed (offline, daemon down) — not the same message.
  const [missing, setMissing] = useState<null | "gone" | "unavailable">(null);

  useEffect(() => {
    if (!ready) return;
    let alive = true;
    void immersionLibrary()
      .then(({ episodes }) => {
        if (!alive) return;
        const route = resolvePendingEpisode(episodes, pending);
        if (route) navigate(route, { replace: true });
        else setMissing("gone");
      })
      .catch(() => {
        if (alive) setMissing("unavailable");
      });
    return () => {
      alive = false;
    };
  }, [ready, pending]);

  useEffect(() => {
    if (!missing) return;
    // Give the notice a beat to register, then go somewhere useful.
    const t = setTimeout(() => {
      const target = backTarget({ page: "relisten", pendingEpisode: pending });
      navigate(target ?? { page: "relisten" }, { replace: true });
    }, 1200);
    return () => clearTimeout(t);
  }, [missing, pending]);

  return (
    <div className="app">
      <div className="center-state">
        {missing === "gone"
          ? "That episode isn't in your library."
          : missing === "unavailable"
            ? "Couldn't load your library."
            : "Opening episode…"}
      </div>
    </div>
  );
}
