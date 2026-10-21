import { parseLineRef, resolveEncounterLine, type ResolvedLine, type SidecarCache } from "./encounterLine";
import { contextsOf } from "./reviewSession";
import type { TodayPrompt } from "./todayReview";
import { hasReviewTiming } from "./spotifySource";

import type { LibraryEpisode } from "./driveLibrary";

export interface TodayOrigin { episode?: LibraryEpisode; sourceStartMs?: number; label: string; line: ResolvedLine | null; source?: string }

/** Keep provenance, transcript and clip tied to one actual encounter. */
export async function resolveTodayOrigin(prompt: TodayPrompt, cache: SidecarCache): Promise<TodayOrigin> {
  if (prompt.owner === "episode") {
    const item = prompt.item;
    const label = [item.show, item.episodeTitle].filter(Boolean).join(" · ") || "Origin not recorded";
    if (!hasReviewTiming(item) || item.episodeId.startsWith("reading:")) return { label, line: null };
    const libraryRef = { kind: "library" as const, episodeId: item.episodeId, lineIndex: 0 };
    const ref = cache.episodeFor(libraryRef) ? libraryRef
      : { kind: "watch" as const, platformId: item.episodeId, lineStartMs: item.lineStartMs };
    const episode = cache.episodeFor(ref);
    const sidecar = episode ? await cache.get(ref) : null;
    const line = sidecar?.lines?.find(l => l.sourceStartMs === item.lineStartMs);
    return { label, episode, sourceStartMs:item.lineStartMs, line: episode && line ? { episode, text: line.text, startMs: line.startMs, endMs: line.endMs, sourceStartMs:line.sourceStartMs } : null };
  }
  const contexts = prompt.originContexts ?? contextsOf(prompt.card);
  let fallback = "Origin not recorded";
  for (const context of contexts) {
    const ref = parseLineRef(context.source);
    if (!ref) continue;
    const episode = cache.episodeFor(ref);
    const label = episode ? [episode.show, episode.title].filter(Boolean).join(" · ")
      : ref.kind === "library" ? ref.episodeId : "Origin recording unavailable";
    if (fallback === "Origin not recorded" || episode) fallback = label;
    const line = await resolveEncounterLine(context.source, cache);
    if (line) return { label, line, source: context.source };
  }
  return { label: fallback, line: null };
}
