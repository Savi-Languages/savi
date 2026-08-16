// Which episodes the player currently has on screen.
//
// The audio-sync loop's endgame is destructive: verified upload → DELETE the
// local deliverable. Run while the player is sitting on that very episode, the
// deletion yanks the files under it — the sidecar refetch 404s, the list shows
// "0 lines · 0:00", and play errors — which reads as data loss even though the
// bytes are safe in Drive. The loop consults this registry and simply keeps
// the local copy until the player moves off the episode; the next cycle
// reclaims it.
//
// Refcounted (matching the self-audio hold pattern): navigation can briefly
// mount the next view before the previous unmounts, and a plain boolean would
// let the unmount of the OLD view clear the hold of the NEW one.

const open = new Map<string, number>();

/** Mark an episode as on-screen. Returns a release fn (safe to call once —
 *  the closure guards double-release, so React strict-mode double effects and
 *  stray extra calls can't underflow the count). */
export function markEpisodeOpen(episodeId: string): () => void {
  open.set(episodeId, (open.get(episodeId) ?? 0) + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const n = (open.get(episodeId) ?? 1) - 1;
    if (n <= 0) open.delete(episodeId);
    else open.set(episodeId, n);
  };
}

/** Every episode id currently held open by some view. */
export function openEpisodeIds(): string[] {
  return [...open.keys()];
}
