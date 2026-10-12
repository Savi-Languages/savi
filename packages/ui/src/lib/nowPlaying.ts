// The persistent-playback store: which episode OWNS the audio, independent of
// where navigation is.
//
// Before this, the player mounted per-route, so its <audio> element — and with
// it the playback tracker, the engagement clock, the heard-event stream, and
// the drive-reclaim guard — died the moment "back" was tapped. The codebase
// already contained the counterexample in miniature: the player deliberately
// stays mounted UNDER the synthesis overlay so the report doesn't tear audio
// down. This store generalizes that to every route: App mounts <PlayerView>
// while an episode is loaded here, full-bleed on its own view and as a mini
// bar everywhere else.
//
// Ownership transfers only on a deliberate PLAY. Opening a different episode
// shows it in preview (transcript + controls, no audio claimed) while this one
// keeps playing — like opening an album while a track plays. Pressing ▶ on
// the preview is what loads it here, with `autoplay` set so the takeover
// starts sound in the same gesture rather than asking for a second tap.
//
// Same ~40-line useSyncExternalStore idiom as navigation/appLang — deliberately
// not context/props, for the same reasons written up in navigation.ts.

import { useSyncExternalStore } from "react";
import type { LibraryEpisode } from "./driveLibrary";

export interface NowPlaying {
  episode: LibraryEpisode;
  /** The show the episode was opened from — expanding the mini player
   *  navigates back INTO that context, so its back button still works. */
  showKey?: string;
  /** Start playing as soon as the audio can — set by a takeover from preview,
   *  where the user already pressed ▶ once and must not have to again. */
  autoplay?: boolean;
  /** Preview seek position to apply when ownership transfers. */
  startMs?: number;
}

let current: NowPlaying | null = null;
const listeners = new Set<() => void>();

function emit(): void {
  for (const l of listeners) l();
}

/** Load an episode into the persistent player (replacing whatever was there —
 *  the player remounts on episode id, which is what stops the old audio). */
export function setNowPlaying(
  episode: LibraryEpisode,
  showKey?: string,
  opts: { autoplay?: boolean; startMs?: number } = {},
): void {
  const autoplay = opts.autoplay === true;
  const startMs = Number.isFinite(opts.startMs) ? Math.max(0, opts.startMs!) : undefined;
  if (current?.episode.id === episode.id) {
    // Same episode re-loaded: keep the object identity so the mounted player
    // is not needlessly remounted mid-playback. Only a real change emits.
    if (
      current.showKey === showKey &&
      current.autoplay === autoplay &&
      current.startMs === startMs
    ) return;
    current = { episode: current.episode, showKey, autoplay, startMs };
  } else {
    current = { episode, showKey, autoplay, startMs };
  }
  emit();
}

/** Unload the player entirely (the mini bar's dismiss, and sign-out). The
 *  player's unmount cleanup handles the rest: pause, tracker flush, position
 *  save, blob revoke. */
export function clearNowPlaying(): void {
  if (current === null) return;
  current = null;
  emit();
}

export function getNowPlaying(): NowPlaying | null {
  return current;
}

export function subscribeNowPlaying(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useNowPlaying(): NowPlaying | null {
  return useSyncExternalStore(subscribeNowPlaying, getNowPlaying, getNowPlaying);
}
