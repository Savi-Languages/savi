// The persistent-playback store: which episode is loaded in the app-wide
// player, independent of where navigation is.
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
// Same ~40-line useSyncExternalStore idiom as navigation/appLang — deliberately
// not context/props, for the same reasons written up in navigation.ts.

import { useSyncExternalStore } from "react";
import type { LibraryEpisode } from "./driveLibrary";

export interface NowPlaying {
  episode: LibraryEpisode;
  revision: number;
  /** The show the episode was opened from — expanding the mini player
   *  navigates back INTO that context, so its back button still works. */
  showKey?: string;
}

let current: NowPlaying | null = null;
const listeners = new Set<() => void>();

function emit(): void {
  for (const l of listeners) l();
}

// A local capture can reclaim a synced episode's display path.
export function playerIdentity(episode: LibraryEpisode): string {
  return JSON.stringify([episode.source, episode.id, episode.captureId]);
}

/** Load an episode into the persistent player (replacing whatever was there —
 *  the player remounts on episode id, which is what stops the old audio). */
export function setNowPlaying(episode: LibraryEpisode, showKey?: string): void {
  if (current && playerIdentity(current.episode) === playerIdentity(episode)) {
    // Same episode re-opened: keep the object identity so the mounted player
    // is not needlessly remounted mid-playback.
    if (current.showKey !== showKey) current = { ...current, showKey };
    else return;
  } else {
    current = { episode, showKey, revision: 0 };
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

let session = 0;

export function resetPlayerSession(): void {
  session++;
  clearNowPlaying();
}

// Bind the completion to this account, even if Takes is no longer open.
export function afterTakeChange(id: string): () => void {
  const owner = session;
  return () => {
    if (session !== owner || current?.episode.id !== id) return;
    if (current.episode.source !== "daemon") return;
    current = { ...current, revision: current.revision + 1 };
    emit();
  };
}

export function playExclusively(active: HTMLAudioElement): void {
  if (active.paused) return;
  const peers = document.querySelectorAll<HTMLAudioElement>(
    "audio[data-relisten]",
  );
  peers.forEach((peer) => {
    if (peer !== active && !peer.paused) peer.pause();
  });
}
