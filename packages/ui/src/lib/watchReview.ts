import { hasReviewTiming } from "./spotifySource";
import { api, daemonApi } from "./instances";
import { immersionLibrary } from "./immersion";
import { resolveAudioUrl, resolveSidecar } from "./audioSource";
import type { Sidecar } from "./types";
export interface WatchReviewItem {
  id: string;
  lang: string;
  episodeId: string;
  show: string;
  episodeTitle: string;
  lineStartMs: number;
  lineEndMs: number;
  lineText: string;
  textTiming?: "timed" | "untimed";
  focus: string;
  meaning: string;
  reason: string;
  kind: "learn" | "refresh" | "hover" | "bookmark" | "discovery";
  feedback?: "already_known" | "too_hard" | "interesting" | null;
  state?: "scheduled" | "candidate" | "bookmark";
  learningKind?: "vocabulary" | "listening";
  context?: string[];
  schedule?: {
    stability: number;
    difficulty: number;
    anchor_ms: number;
    reviews: number;
  };
  createdAtMs: number;
  dueAtMs: number;
  dismissed: boolean;
}
export async function watchReviewRequest<T>(
  path = "",
  method = "GET",
  body?: unknown,
): Promise<T> {
  const response = await api.fetchRaw(`${api.baseUrl}/v2/watch-review${path}`, {
    method,
    headers: {
      authorization: `Bearer ${api.token ?? ""}`,
      "content-type": "application/json",
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (!response.ok) {
    const detail = await response.json().catch(() => null);
    throw new Error(
      detail?.error ||
        `Watching review unavailable (${response.status}). Your saved items ` +
          `are unchanged.`,
    );
  }
  return response.json() as Promise<T>;
}
/**
 * Browser times are source times; audio in the library uses condensed times.
 */
export function locateReviewAudio(
  sidecar: Sidecar,
  sourceStartMs: number,
): { startMs: number; endMs: number } | null {
  const line = sidecar.lines.find((l) => l.sourceStartMs === sourceStartMs);
  return line ? { startMs: line.startMs, endMs: line.endMs } : null;
}
export async function reviewAudio(item: WatchReviewItem): Promise<{
  url: string;
  startMs: number;
  endMs: number;
  revoke?: () => void;
} | null> {
  if (!hasReviewTiming(item)) return null;
  const matches = (e: {id: string; captureId?: string | null}) =>
    e.id === item.episodeId || e.captureId === item.episodeId.replace(/[^a-zA-Z0-9._-]+/g, "_");
  // A local clip must not wait on an unavailable Drive account.
  const local = !daemonApi.hasBaseUrl ? undefined : await daemonApi.getEpisodes().then(r => r.episodes.find(matches)).catch(() => undefined);
  const episode = local ? { ...local, source: "daemon" as const } : (await immersionLibrary()).episodes.find(matches);
  if (!episode) return null;
  const span = locateReviewAudio(
    await resolveSidecar(episode),
    item.lineStartMs,
  );
  return span ? { ...(await resolveAudioUrl(episode)), ...span } : null;
}
export function dueWatchItems(
  items: WatchReviewItem[],
  lang: string,
  now = Date.now(),
): WatchReviewItem[] {
  return items
    .filter(
      (i) =>
        i.lang === lang &&
        !i.dismissed &&
        (i.state ?? "scheduled") === "scheduled" &&
        i.dueAtMs <= now,
    )
    .sort((a, b) => a.dueAtMs - b.dueAtMs || a.createdAtMs - b.createdAtMs);
}
