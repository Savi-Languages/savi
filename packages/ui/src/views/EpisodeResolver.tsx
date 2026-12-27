import "../coast/resolver.css";
import Icon from "./Icon";
import LoadingLabel from "./LoadingLabel";
// The show or episode a URL names, before the library is loaded (0.76.4).
//
// A reload, a restored tab (Chrome on Android discards backgrounded tabs and
// reloads them on return), or history forward lands on a show/episode URL
// carrying only opaque tokens. Load the library, find what they name, and
// swap in the real route — replacing, not pushing, so history doesn't grow.
//
// Keep a missing link open for retry. An incomplete listing is a separate
// state because it cannot establish that a recording is missing.

import { useEffect, useState } from "react";
import { episodeByDriveFile, libraryListing } from "../lib/immersion";
import {
  loadAudioSync,
  useAudioSyncLoaded,
  useAudioSyncLoadFailed,
} from "../lib/audioSyncSettings";
import { api } from "../lib/instances";
import { goBack, isDriveFileToken, navigate } from "../lib/navigation";
import {
  outcomeForEpisode,
  pendingOutcome,
  type PendingRoute,
} from "../lib/episodeRoute";

/** After this long without an answer, say so (and keep offering Back). */
const SLOW_MS = 12_000;

interface Props {
  pending: PendingRoute;
}

export default function EpisodeResolver({ pending }: Props) {
  // Drive episodes only list once the roaming audio-sync setting is in (the
  // auth gate loads it after the token); listing before that would miss every
  // synced episode — on the phone, all of them.
  const syncLoaded = useAudioSyncLoaded();
  const syncFailed = useAudioSyncLoadFailed();
  const ready = syncLoaded || syncFailed;
  const [state, setState] = useState<"loading" | "gone" | "unavailable">(
    "loading",
  );
  const [slow, setSlow] = useState(false);
  const [attempt, setAttempt] = useState(0);

  const isShow = "pendingShow" in pending;
  // An episode link carrying a Drive file id resolves from that episode's own
  // files first (no listing, no waiting on settings); only if that misses
  // does the full listing below decide found / gone / unavailable.
  const driveFileId =
    "pendingEpisode" in pending &&
    isDriveFileToken(pending.pendingEpisode.token)
      ? pending.pendingEpisode.token
      : null;
  const [direct, setDirect] = useState<"trying" | "missed">(
    driveFileId ? "trying" : "missed",
  );

  // Real Back: browser back when the entry beneath IS where this goes (show →
  // episode → reload → Back must not leave two identical show entries),
  // otherwise this entry is replaced. The current route is `pending`.
  const leave = () => goBack();

  // Retry the whole chain, not just the listing: if the audio-sync setting
  // failed to load (or never finished — the API client has no timeout),
  // Drive is never listed and every Retry would fail the same way.
  const retry = () => {
    setState("loading");
    if (syncFailed || !syncLoaded) {
      const settings = api.getSettings("audioSyncSettings", { retry: "wait" });
      void loadAudioSync(api, settings).finally(() => setAttempt((n) => n + 1));
    } else {
      setAttempt((n) => n + 1);
    }
  };

  useEffect(() => {
    if (!driveFileId || !("pendingEpisode" in pending)) return;
    let alive = true;
    setDirect("trying");
    void episodeByDriveFile(driveFileId)
      .then((episode) => {
        if (!alive) return;
        if (episode)
          navigate(outcomeForEpisode(episode, pending.pendingEpisode), {
            replace: true,
          });
        else setDirect("missed");
      })
      .catch(() => {
        if (alive) setDirect("missed");
      });
    return () => {
      alive = false;
    };
  }, [driveFileId, pending, attempt]);

  useEffect(() => {
    if (!ready || direct !== "missed") return;
    let alive = true;
    setState("loading");
    void libraryListing()
      .then((listing) => {
        if (!alive) return;
        const outcome = pendingOutcome(listing, pending);
        if (outcome.kind === "found")
          navigate(outcome.route, { replace: true });
        else setState(outcome.kind);
      })
      .catch(() => {
        if (alive) setState("unavailable");
      });
    return () => {
      alive = false;
    };
  }, [ready, direct, pending, attempt]);

  useEffect(() => {
    if (state !== "loading") return;
    setSlow(false);
    const t = setTimeout(() => setSlow(true), SLOW_MS);
    return () => clearTimeout(t);
  }, [state, attempt]);

  return (
    <div className="app">
      <section className="coast-resolver">
        <span>
          <Icon name={state === "loading" ? "clock" : "refresh"} size={28} />
        </span>
        {state === "gone" ? (
          <>
            <h1>
              {isShow
                ? "This show isn’t in your library"
                : "This episode isn’t in your library"}
            </h1>
            <p>It may have moved, or it may belong to a different account.</p>
          </>
        ) : state === "unavailable" ? (
          <h1>Couldn't load your library.</h1>
        ) : (
          <LoadingLabel>
            {slow ? "Still opening the" : "Opening"}{" "}
            {isShow ? "show" : "episode"}…
          </LoadingLabel>
        )}
        {(state !== "loading" || slow) && (
          <button onClick={retry}>
            <Icon name="refresh" size={18} /> Retry
          </button>
        )}
        {state === "gone" ? (
          <button
            onClick={() => navigate({ page: "relisten" }, { replace: true })}
          >
            All shows
          </button>
        ) : (
          <button onClick={leave}>Back</button>
        )}
      </section>
    </div>
  );
}
