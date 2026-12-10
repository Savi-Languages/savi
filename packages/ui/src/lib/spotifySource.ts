export interface ReviewSource {
  episodeId: string;
  lineStartMs: number;
  lineEndMs?: number;
  textTiming?: string;
}
export const hasReviewTiming = (item: {
  textTiming?: string;
  lineStartMs?: number;
  lineEndMs?: number;
}) =>
  item.textTiming !== "untimed" &&
  (item.lineEndMs === undefined ||
    (Number.isFinite(item.lineEndMs) &&
      item.lineStartMs !== undefined &&
      item.lineStartMs >= 0 &&
      item.lineEndMs > item.lineStartMs));
/**
 * Construct trusted links from canonical IDs, never from arbitrary saved HTML.
 */
export function reviewSourceLink(
  item: ReviewSource,
): { url: string; label: string } | null {
  const match = item.episodeId.match(
    /^spotify:(track|episode):([A-Za-z0-9]{22})$/,
  );
  if (!match) return null;
  const episode = match[1] === "episode";
  const timestamp =
    episode &&
    hasReviewTiming(item) &&
    Number.isFinite(item.lineStartMs) &&
    item.lineStartMs > 0
      ? `?t=${Math.floor(item.lineStartMs / 1000)}`
      : "";
  return {
    url: `https://open.spotify.com/${match[1]}/${match[2]}${timestamp}`,
    label: episode ? "Open episode in Spotify" : "Open song in Spotify",
  };
}
