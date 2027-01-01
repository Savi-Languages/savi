import { ApiError } from "./api";
import { notifyKnowledgeChanged } from "./knowledgeChanges";
import { hasReviewTiming } from "./spotifySource";
import { api } from "./instances";
import { recordingSources } from "./recordingSources";
import {
  legacyCueText,
  normalizeCueText,
  readingSubtitleText,
} from "./readingSubtitleText";
import { resolveAudioUrl, resolveSidecar } from "./audioSource";
import type { Sidecar } from "./types";
export interface WatchReviewItem {
  bookmarked?: boolean;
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
  admittedAtMs?: number | null;
  createdAtMs: number;
  dueAtMs: number;
  dismissed: boolean;
}
export function isSaved(item: WatchReviewItem) {
  // Older records predate the independent switch and were listed in Saved.
  return (
    item.bookmarked ??
    (!item.dismissed &&
      (item.kind === "bookmark" ||
        item.state === "bookmark" ||
        item.state === "scheduled"))
  );
}

export async function watchReviewRequest<T>(
  path = "",
  method = "GET",
  body?: unknown,
  signal?: AbortSignal,
): Promise<T> {
  const response = await api.fetchRaw(`${api.baseUrl}/v2/watch-review${path}`, {
    method,
    signal,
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
  text?: string,
): { startMs: number; endMs: number } | null {
  const line = locateReviewLine(sidecar.lines, sourceStartMs, text);
  return line ? { startMs: line.startMs, endMs: line.endMs } : null;
}

export function locateReviewLine(
  lines: Sidecar["lines"],
  sourceStartMs: number,
  text?: string,
) {
  if (!Number.isFinite(sourceStartMs) || sourceStartMs < 0) return null;
  // Older records only identify the time. When text is present, even a
  // unique timestamp can point at a replaced track or a different caption.
  const spellings =
    text === undefined
      ? undefined
      : new Set([
          normalizeCueText(text),
          normalizeCueText(readingSubtitleText(text).text),
          legacyCueText(text),
          // SRT capture removes tags (even <br>) and ASS overrides.
          // Keep literal spaces between words, as in savi-core.
          normalizeCueText(text.replace(/<[^>]*>|\{[^}]*\}/g, "")),
        ]);
  spellings?.delete("");
  const matches = lines.filter(
    (line) =>
      line.sourceStartMs === sourceStartMs &&
      (!spellings ||
        (typeof line.text === "string" &&
          spellings.has(normalizeCueText(line.text)))),
  );
  if (matches.length !== 1) return null;
  const { startMs, endMs } = matches[0];
  if (
    !Number.isFinite(startMs) ||
    !Number.isFinite(endMs) ||
    startMs < 0 ||
    endMs <= startMs
  )
    return null;
  return matches[0];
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
    if (record.document.source) {
      const { resolveEpisodeReadingAudio } =
        await import("./episodeReadingLibrary");
      const audio = await resolveEpisodeReadingAudio(repository, record);
      return { ...audio, startMs: sentence.startMs, endMs: sentence.endMs };
    }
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
  for await (const episode of recordingSources(
    item.episodeId,
    null,
    item.lang,
  )) {
    try {
      const sidecar = await resolveSidecar(episode);
      if (item.lang && sidecar.lang !== item.lang) continue;
      const span = locateReviewAudio(sidecar, item.lineStartMs, item.lineText);
      if (span) return { ...(await resolveAudioUrl(episode)), ...span };
    } catch {
      // A pruned local take can still have a playable native or Drive copy.
    }
  }
  return null;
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
