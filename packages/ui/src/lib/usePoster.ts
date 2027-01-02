// Show artwork lookup, client side (SV-22).
//
// Artwork is decoration: every failure path here resolves to "no poster", and
// the caller draws its generated tile. Nothing about this hook can break the
// grid.

import { useEffect, useState } from "react";
import { ApiError } from "./api";
import { api } from "./instances";

/** Remembered lookups, so re-entering the grid doesn't re-ask the cloud for
 *  artwork it already resolved this session. Module-level: the grid mounts and
 *  unmounts constantly as the user navigates. */
const memo = new Map<string, Art | null>();

/** Show keys whose lookup is already in flight, so a grid of N tiles mounting
 *  at once issues one request per show rather than N. */
const inFlight = new Map<string, Promise<Art | null>>();

/** Both shapes TMDB gives us. Tiles are 16:9, so the backdrop is the primary
 *  and the poster is the fallback — the reverse of what the API name suggests.
 */
export interface Art {
  posterUrl: string | null;
  backdropUrl: string | null;
}

/**
 * A show's artwork, or `null` while unknown or unavailable.
 *
 * `enabled: false` skips the request entirely — used for shows that already
 * have artwork from a cheaper source (a YouTube thumbnail needs no lookup).
 */
export function usePoster(
  showKey: string,
  title: string,
  enabled = true,
): Art | null {
  return usePosterState(showKey, title, enabled) ?? null;
}

// undefined means the lookup is still pending. Avoid flashing a fallback
// illustration before a real poster has had a chance to load.
export function usePosterState(
  showKey: string,
  title: string,
  enabled = true,
): Art | null | undefined {
  // A stable show ID can arrive with a different search title after a rename.
  const lookupKey = JSON.stringify([showKey, title]);
  const [result, setResult] = useState(() => ({
    key: lookupKey,
    art: memo.get(lookupKey),
  }));

  useEffect(() => {
    if (!enabled || !showKey || !title) return;
    if (memo.has(lookupKey)) {
      setResult({ key: lookupKey, art: memo.get(lookupKey) ?? null });
      return;
    }

    let alive = true;
    let pending = inFlight.get(lookupKey);
    if (!pending) {
      pending = api
        .showPoster(showKey, title)
        .then((r): Art | null =>
          r.posterUrl || r.backdropUrl
            ? {
                posterUrl: r.posterUrl ?? null,
                backdropUrl: r.backdropUrl ?? null,
              }
            : null,
        )
        .then((resolved) => {
          memo.set(lookupKey, resolved);
          return resolved;
        })
        .catch((error) => {
          // Deployments without artwork should not be queried on every visit.
          // A network failure can recover when the learner returns.
          if (error instanceof ApiError && error.status === 501)
            memo.set(lookupKey, null);
          return null;
        })
        .finally(() => inFlight.delete(lookupKey));
      inFlight.set(lookupKey, pending);
    }
    void pending.then((resolved) => {
      if (alive) setResult({ key: lookupKey, art: resolved });
    });

    return () => {
      alive = false;
    };
  }, [showKey, title, enabled, lookupKey]);

  if (!enabled || !showKey || !title) return null;
  return result.key === lookupKey ? result.art : undefined;
}

/** Test seam — the memo is module-level and would leak between cases. */
export function resetPosterCache(): void {
  memo.clear();
  inFlight.clear();
}
