import { guardAccount } from "./accountSubject";
import { api, daemonApi, drive } from "./instances";
import { resolveSidecar } from "./audioSource";
import type { LibraryEpisode } from "./driveLibrary";
import type { WatchReviewItem } from "./watchReview";
import { watchReviewRequest } from "./watchReview";
export type DiscoveryStatus = {
  enabled: boolean;
  used: number;
  limit: number;
  remaining: number;
  resetsAtMs: number;
};
export type DiscoveryReport = {
  status: string;
  added: number;
  summary: string;
  model?: string;
  fullTranscriptLines?: number;
  picks?: Array<{
    id: string;
    focus: string;
    reason: string;
    rank: number;
    frequency: Array<{
      lemma: string;
      episodeCount: number;
      priorExposureDays: number;
      dictionary: {
        common?: boolean;
        newspaperRankBand?: number[];
        sourceUrl?: string;
      };
    }>;
  }>;
};
export const discoveryStatus = () =>
  watchReviewRequest<DiscoveryStatus>("/discover");
export async function discoverEpisode(
  episode: LibraryEpisode,
  items: WatchReviewItem[],
): Promise<DiscoveryReport> {
  const check = guardAccount(api);
  const sidecar = await resolveSidecar(episode);
  check();
  const watchedStartsMs = [
    ...new Set(
      sidecar.lines
        .map((l) => l.sourceStartMs)
        .filter(
          (v): v is number => typeof v === "number" && Number.isFinite(v),
        ),
    ),
  ];
  if (!watchedStartsMs.length)
    throw Error(
      "This episode has no recorded subtitle positions. No unseen lines were " +
        "selected.",
    );
  let response: Response;
  if (episode.source === "drive") {
    if (!episode.drive?.subtitlesFileId)
      throw Error(
        "The full subtitle track has not synced for this episode yet.",
      );
    response = await drive.getMedia(episode.drive.subtitlesFileId);
  } else {
    response = await daemonApi.fetchRaw(
      `${daemonApi.baseUrl}/v2/episodes/` +
        `${encodeURIComponent(episode.id)}/subtitles`,
      { headers: { authorization: `Bearer ${daemonApi.token ?? ""}` } },
    );
  }
  if (!response.ok)
    throw Error(
      "Full episode subtitles are unavailable. A condensed recording is not " +
        "enough for this scan.",
    );
  const subtitles = await response.text();
  check();
  if (subtitles.length > 500000)
    throw Error("This subtitle track is too large for a complete analysis.");
  const existing = items.find(
    (i) =>
      i.lang === episode.lang &&
      (i.episodeId === episode.id ||
        i.episodeId.replace(/[^a-zA-Z0-9._-]+/g, "_") === episode.captureId),
  );
  const episodeId = existing?.episodeId ?? episode.captureId ?? episode.id;
  return watchReviewRequest<DiscoveryReport>("/discover", "POST", {
    lang: episode.lang,
    episodeId,
    show: episode.show ?? "",
    episodeTitle: episode.title,
    subtitles,
    watchedStartsMs,
  });
}
