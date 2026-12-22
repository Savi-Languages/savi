import type { MediaIdentity } from "./mediaIdentity";
export interface TargetWord {
  lemma: string;
  reading: string | null;
  gloss: string | null;
  reason: string;
  count: number;
  firstAtMs: number;
  firstCueIndex: number;
  exampleCue: string;
  band: number | null;
  supersense?: string;
  recall: number;
  score: number;
  episodesAway: number;
}
export interface TargetResponse {
  profileHash: string;
  deckVersion: string;
  targets: TargetWord[];
  source: "ai" | "rules";
  generatedAtMs: number;
  retryAfterMs: number | null;
  timing: "approximate-provider-cues";
}
export function episodeTargetsPath(
  identity: MediaIdentity,
  lang: string,
): string {
  if (identity.mediaType !== "tv")
    throw new Error("Target words currently support TV episodes.");
  return `/v2/episodes/${identity.tmdbId}/${identity.season}/${identity.episode}/targets?lang=${encodeURIComponent(lang)}`;
}

export type TargetDecision =
  | "target_accepted"
  | "target_dismissed_known"
  | "target_dismissed_not_this";
export function targetAction(
  identity: MediaIdentity,
  lang: string,
  lemma: string,
  kind: TargetDecision,
) {
  const now = Date.now();
  return {
    id: crypto.randomUUID(),
    kind,
    lang: lang.split(/[-_]/, 1)[0]!.trim().toLowerCase(),
    lemma,
    pos: null,
    intervalDays: null,
    source: `episode:${identity.tmdbId}:S${identity.season}E${identity.episode}`,
    occurredAtMs: now,
    createdAtMs: now,
  };
}

export interface SeasonTargets {
  episodes: { episode: number; targets: TargetWord[] }[];
  topWords: TargetWord[];
  source: "rules";
}
