import { episodeCache } from "./instances";
import type { Sidecar } from "./types";
import type { WatchReviewItem } from "./watchReview";

// A matching caption alone is ambiguous when a line occurs twice.
export async function downloadedCue(item: WatchReviewItem) {
  const copies = (await episodeCache.listDownloadedSummaries()).filter(
    (e) =>
      (!e.lang || e.lang === item.lang) &&
      (e.id === item.episodeId || e.captureId === item.episodeId),
  );
  if (copies.length !== 1) return;
  const ep = copies[0];
  const sidecar = async (): Promise<Sidecar> =>
    (await episodeCache.saved(ep.id, "sidecar", ep.captureId)).json();
  const data = await sidecar();
  if (data.lang !== item.lang) return;
  const cues = data.lines.filter(
    (line) =>
      line.sourceStartMs === item.lineStartMs && line.text === item.lineText,
  );
  if (cues.length !== 1) return;
  return { ep, sidecar, data, index: data.lines.indexOf(cues[0]) };
}
