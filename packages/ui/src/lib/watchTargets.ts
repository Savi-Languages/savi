import { watchReviewRequest, type WatchReviewItem } from "./watchReview";

type Source = Pick<
  WatchReviewItem,
  "lang" | "episodeId" | "lineStartMs" | "lineText" | "textTiming"
>;

function sourceKey(item: Source) {
  return JSON.stringify([
    item.lang,
    item.episodeId,
    item.lineStartMs,
    item.textTiming === "untimed" ? item.lineText.trim() : null,
  ]);
}

// Older servers only accept POST. Keep successful additions across navigation
// for this account without storing subtitle text on disk.
const additions = new Map<string, Set<string>>();
function keyFor(owner: string | null, item: Source) {
  return JSON.stringify([owner, sourceKey(item)]);
}

export function rememberTargets(
  owner: string | null,
  item: Source,
  added: WatchReviewItem[],
) {
  if (!owner) return;
  const key = keyFor(owner, item);
  const saved = additions.get(key) ?? new Set<string>();
  for (const row of added) saved.add(row.focus.trim());
  additions.set(key, saved);
  if (additions.size > 100) additions.delete(additions.keys().next().value!);
}

export function savedTargets(
  owner: string | null,
  item: WatchReviewItem,
  rows: WatchReviewItem[],
) {
  const key = keyFor(owner, item);
  const saved = new Set(additions.get(key));
  for (const row of rows) {
    if (
      row.id !== item.id &&
      !row.dismissed &&
      row.state !== "candidate" &&
      row.learningKind !== "listening" &&
      row.focus &&
      keyFor(owner, row) === key
    )
      saved.add(row.focus.trim());
  }
  return [...saved];
}

export async function fetchSavedTargets(id: string, signal: AbortSignal) {
  const result = await watchReviewRequest<{ focuses: string[] }>(
    "/" + encodeURIComponent(id) + "/targets",
    "GET",
    undefined,
    signal,
  );
  return result.focuses;
}
