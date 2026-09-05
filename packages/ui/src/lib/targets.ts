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
