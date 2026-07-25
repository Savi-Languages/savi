// Show artwork lookup, client side (SV-22).
//
// Artwork is decoration: every failure path here resolves to "no poster", and
// the caller draws its generated tile. Nothing about this hook can break the
// grid.

import { useEffect, useState } from "react";
import { api } from "./instances";

/** Remembered lookups, so re-entering the grid doesn't re-ask the cloud for
 *  artwork it already resolved this session. Module-level: the grid mounts and
 *  unmounts constantly as the user navigates. */
const memo = new Map<string, string | null>();

/** Show keys whose lookup is already in flight, so a grid of N tiles mounting
 *  at once issues one request per show rather than N. */
const inFlight = new Map<string, Promise<string | null>>();

/**
 * The poster URL for a show, or `null` while unknown or unavailable.
 *
 * `enabled: false` skips the request entirely — used for shows that already
 * have artwork from a cheaper source (a YouTube thumbnail needs no lookup).
 */
export function usePoster(
  showKey: string,
  title: string,
  enabled = true,
): string | null {
  const [url, setUrl] = useState<string | null>(() => memo.get(showKey) ?? null);

  useEffect(() => {
    if (!enabled || !showKey || !title) return;
    if (memo.has(showKey)) {
      setUrl(memo.get(showKey) ?? null);
      return;
    }

    let alive = true;
    let pending = inFlight.get(showKey);
    if (!pending) {
      pending = api
        .showPoster(showKey, title)
        .then((r) => r.posterUrl ?? null)
        // 501 (no token configured), 401, offline — all mean the same thing to
        // a caller that has a tile to fall back on.
        .catch(() => null)
        .then((resolved) => {
          memo.set(showKey, resolved);
          inFlight.delete(showKey);
          return resolved;
        });
      inFlight.set(showKey, pending);
    }
    void pending.then((resolved) => {
      if (alive) setUrl(resolved);
    });

    return () => {
      alive = false;
    };
  }, [showKey, title, enabled]);

  return url;
}

/** Test seam — the memo is module-level and would leak between cases. */
export function resetPosterCache(): void {
  memo.clear();
  inFlight.clear();
}
