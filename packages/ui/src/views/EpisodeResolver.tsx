import LoadingLabel from "./LoadingLabel";
// The show or episode a URL names, before the library is loaded (0.76.4).
//
// A reload, a restored tab (Chrome on Android discards backgrounded tabs and
// reloads them on return), or history forward lands on a show/episode URL
// carrying only opaque tokens. Load the library, find what they name, and
// swap in the real route — replacing, not pushing, so history doesn't grow.
//
// Leaving the URL is reserved for an episode that is provably gone: every
// library source answered and none has it. If any source failed (offline,
// Drive listing down, settings unreachable) absence proves nothing, so the
// URL stays and the listener gets Retry — the restored tab's place is the
// whole point of this feature.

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
      void loadAudioSync(api).finally(() => setAttempt((n) => n + 1));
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

  // Provably gone: give the notice a beat to register, then go somewhere
  // useful. (The component is keyed by URL, so this can't fire for another.)
  useEffect(() => {
    if (state !== "gone") return;
    const t = setTimeout(leave, 1200);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `leave` reads
    // only `pending`
  }, [state, pending]);

  return (
    <div className="app">
      <div className="center-state">
        <div>
          <p>
            {state === "gone" ? (
              isShow ? (
                "That show isn't in your library."
              ) : (
                "That episode isn't in your library."
              )
            ) : state === "unavailable" ? (
              "Couldn't load your library."
            ) : (
              <LoadingLabel>
                {slow ? "Still opening the" : "Opening"}{" "}
                {isShow ? "show" : "episode"}…
              </LoadingLabel>
            )}
          </p>
          {state !== "gone" && (
            <div
              className="flex justify-center gap-2"
              style={{ marginTop: 12 }}
            >
              {(state === "unavailable" || slow) && (
                <button className="primary-btn" onClick={retry}>
                  Retry
                </button>
              )}
              <button className="secondary-btn" onClick={leave}>
                Back
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
