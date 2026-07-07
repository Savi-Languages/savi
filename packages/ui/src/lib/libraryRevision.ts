// A trivial "the episode library changed on the daemon — reload it" signal.
// Cross-component: the settings drawer (e.g. after restoring episodes on Drive
// disconnect) bumps it, and EpisodeList — mounted underneath the drawer —
// re-fetches. useSyncExternalStore, same shape as the other tiny stores.

import { useSyncExternalStore } from "react";

let revision = 0;
const listeners = new Set<() => void>();

/** Signal that the local library changed and any list view should reload. */
export function bumpLibrary(): void {
  revision += 1;
  for (const l of listeners) l();
}

export function getLibraryRevision(): number {
  return revision;
}

export function useLibraryRevision(): number {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    getLibraryRevision,
  );
}
