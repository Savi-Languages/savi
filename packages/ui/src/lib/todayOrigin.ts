import { parseLineRef, resolveEncounterLine, type ResolvedLine, type SidecarCache } from "./encounterLine";
import { contextsOf } from "./reviewSession";
import type { TodayPrompt } from "./todayReview";

export interface TodayOrigin { label: string; line: ResolvedLine | null; source?: string }

/** Keep provenance, transcript and clip tied to one actual encounter. */
export async function resolveTodayOrigin(prompt: TodayPrompt, cache: SidecarCache): Promise<TodayOrigin> {
  if (prompt.owner === "episode") return { label: [prompt.item.show, prompt.item.episodeTitle].filter(Boolean).join(" · ") || "Origin not recorded", line: null };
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
