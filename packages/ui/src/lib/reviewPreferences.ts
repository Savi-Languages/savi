import { clampSessionSize } from "./reviewSession";
import type { ReviewDirection } from "./types";
import type { ShelfPage, ShelfQuery } from "./reviewEpisodeShelf";

function keys(account: string, lang: string) {
  const suffix = ":" + account + ":" + lang;
  return {
    mode: "soak.review.direction" + suffix,
    size: "soak.review.set-size" + suffix,
  };
}

/** A roaming size is a fallback for a device without a local choice. */
export function roamingReviewSize(value: unknown) {
  if (!value || typeof value !== "object" || !("sessionSize" in value))
    return undefined;
  return value.sessionSize === undefined
    ? undefined
    : clampSessionSize(value.sessionSize);
}

export function reviewPreferences(account: string, lang: string) {
  const key = keys(account, lang);
  let mode: ReviewDirection = "comprehension";
  let size: number | undefined;
  try {
    if (localStorage.getItem(key.mode) === "production") mode = "production";
    const value = Number(localStorage.getItem(key.size));
    if (Number.isInteger(value) && value > 0) size = clampSessionSize(value);
  } catch {
    // The current visit can still use the controls without storage.
  }
  return { mode, size };
}

export function saveReviewPreferences(
  account: string,
  lang: string,
  prefs: { mode?: ReviewDirection; size?: number },
) {
  const key = keys(account, lang);
  try {
    if (prefs.mode) localStorage.setItem(key.mode, prefs.mode);
    if (prefs.size) localStorage.setItem(key.size, String(prefs.size));
  } catch {
    // Storage may be unavailable in private windows.
  }
}

// A session can be larger than the service's page limit.
export async function episodeSet(
  fetch: (query: ShelfQuery) => Promise<ShelfPage>,
  query: ShelfQuery,
  pending: Set<string>,
) {
  const page: ShelfPage = { items: [], episodes: [], next: null };
  const seen = new Set(pending);
  const cursors = new Set<string>();
  let after = query.after;
  do {
    if (after) {
      if (cursors.has(after)) throw Error("Repeated episode cursor");
      cursors.add(after);
    }
    const batch = await fetch({
      ...query,
      after,
      limit: Math.min(24, query.limit - page.items.length),
    });
    for (const item of batch.items) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      page.items.push(item);
    }
    page.next = batch.next;
    after = batch.next ?? undefined;
  } while (after && page.items.length < query.limit);
  return page;
}
