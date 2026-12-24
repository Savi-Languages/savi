import { ApiError } from "./api";
import { notifyKnowledgeChanged } from "./knowledgeChanges";
import { hasReviewTiming } from "./spotifySource";
import { api, daemonApi } from "./instances";
import { immersionLibrary } from "./immersion";
import { resolveAudioUrl, resolveSidecar } from "./audioSource";
import type { Sidecar } from "./types";
export interface WatchReviewItem {
  learningPoint?: {
    id: string;
    term: string;
    meaning: string;
    forms: string[];
  } | null;
  id: string;
  lang: string;
  episodeId: string;
  show: string;
  episodeTitle: string;
  lineStartMs: number;
  lineEndMs: number;
  textTiming?: "timed" | "untimed";
  lineText: string;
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
    throw new ApiError(
      response.status,
      detail?.error ||
        `Watching review unavailable (${response.status}). Your saved items ` +
          `are unchanged.`,
      `${api.baseUrl}/v2/watch-review${path}`,
    );
  }
  const result = (await response.json()) as T;
  if (
    method === "PUT" &&
    body &&
    ["already_known", "learn", "undo_known"].includes(
      (body as { rating?: string }).rating ?? "",
    )
  )
    notifyKnowledgeChanged();
  return result;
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
  const reading = item.episodeId.match(/^reading:([0-9a-f-]{36}):(\d+)$/i);
  if (reading) {
    const { ReadingRepository } = await import("./readingRepository");
    const { loadReadingAudio } = await import("./readingAudio");
    const repository = new ReadingRepository();
    const { record } = await repository.open(reading[1]);
    const sentence = record.document.sentences[Number(reading[2])];
    if (
      !sentence ||
      sentence.text !== item.lineText ||
      sentence.startMs === undefined ||
      sentence.endMs === undefined
    )
      return null;
    const blob = await loadReadingAudio(repository, record);
    if (!blob) return null;
    const url = URL.createObjectURL(blob);
    return {
      url,
      startMs: sentence.startMs,
      endMs: sentence.endMs,
      revoke: () => URL.revokeObjectURL(url),
    };
  }
  const matches = (e: { id: string; captureId?: string | null }) =>
    e.id === item.episodeId ||
    e.captureId === item.episodeId.replace(/[^a-zA-Z0-9._-]+/g, "_");
  // A local clip must not wait on an unavailable Drive account.
  const local = !daemonApi.hasBaseUrl
    ? undefined
    : await daemonApi
        .getEpisodes()
        .then((r) => r.episodes.find(matches))
        .catch(() => undefined);
  const episode = local
    ? { ...local, source: "daemon" as const }
    : (await immersionLibrary()).episodes.find(matches);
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
    .filter((i) => i.lang === lang && isWatchReviewReady(i, now))
    .sort((a, b) => a.dueAtMs - b.dueAtMs || a.createdAtMs - b.createdAtMs);
}

// A subtitle timestamp can be present without a corresponding audio file.
export function canRateListening(
  item: WatchReviewItem,
  playedId: string | null,
): boolean {
  return (
    hasReviewTiming(item) &&
    (!item.episodeId.startsWith("reading:") || item.id === playedId)
  );
}

/**
 * One readiness contract for every review kind; saved interest is not
 * admission.
 */
export function isWatchReviewReady(
  item: WatchReviewItem,
  now: number,
): boolean {
  return (
    !item.dismissed &&
    item.feedback !== "already_known" &&
    (item.state ?? "scheduled") === "scheduled" &&
    item.dueAtMs <= now
  );
}
