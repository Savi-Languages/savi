import {
  parseMediaTitle,
  validIdentity,
  type MediaIdentity,
} from "../mediaIdentity";
import type { NetflixShowGroup } from "../netflixPreview";
import { sourceEvidence, type EvidenceQuote } from "../netflixEvidence";

export interface ResearchSource {
  url: string;
  title: string;
  content?: string;
}
export interface NetflixResearch {
  text: string;
  sources: ResearchSource[];
}
export interface NetflixCandidate {
  overview?: string | null;
  seasonName?: string;
  key: string;
  identity: MediaIdentity;
  episodeTitle?: string;
  airDate?: string | null;
  year?: number | null;
}
export interface NetflixSuggestion {
  index: number;
  identity: MediaIdentity;
  episodeTitle?: string;
  year?: number | null;
  reason: string;
  evidence?: EvidenceQuote[];
  numberingChanged?: boolean;
  sources?: ResearchSource[];
  overview?: string | null;
  airDate?: string | null;
  sourceUrl?: string;
}
export interface NetflixAiResult {
  suggestions: NetflixSuggestion[];
  candidates: number;
  unresolved: number;
  research?: NetflixResearch;
}
export type Catalog = {
  show: {
    title: string;
    year?: number;
    seasonCount?: number;
    aliases?: string[];
    seasons?: { seasonNumber: number; name?: string }[];
  };
  season: {
    episodes: {
      episodeNumber: number;
      name?: string;
      overview?: string | null;
      runtimeMinutes?: number | null;
      airDate?: string | null;
    }[];
  };
};
export const pending = (group: NetflixShowGroup) =>
  group.entries.filter(
    (e) => !e.value.skip && e.value.status === "needs-match",
  );
const available = (candidate: NetflixCandidate, date: string) =>
  (!candidate.airDate || candidate.airDate <= date) &&
  (!candidate.year || candidate.year <= Number(date.slice(0, 4)));
export function allowed(
  group: NetflixShowGroup,
  index: number,
  candidates: NetflixCandidate[],
  research?: NetflixResearch,
): NetflixCandidate[] {
  const entry = pending(group).find((e) => e.index === index);
  if (!entry) return [];
  const parsed = parseMediaTitle(entry.value.row.title);
  const eligible = candidates.filter((c) => available(c, entry.value.row.date));
  if (parsed.episode === undefined) {
    // A generic film/series title cannot identify a remake from web knowledge.
    if (
      !parsed.episodeTitle &&
      new Set(eligible.map((c) => c.identity.tmdbId)).size > 1
    )
      return [];
    return eligible;
  }
  const numbered = eligible.filter(
    (c) =>
      c.identity.mediaType === "tv" &&
      c.identity.episode === parsed.episode &&
      (parsed.season === undefined || c.identity.season === parsed.season),
  );
  // External research can investigate alternate ordering within one identified
  // series. It cannot establish which remake or omitted season was watched.
  if (
    parsed.season !== undefined &&
    research?.sources.length &&
    new Set(eligible.map((c) => c.identity.tmdbId)).size === 1
  )
    return eligible.filter((c) => c.identity.mediaType === "tv");
  // An episode number cannot establish which remake or omitted season was
  // watched.
  return numbered.length === 1 ? numbered : [];
}
export function validateNetflixSuggestions(
  value: unknown,
  group: NetflixShowGroup,
  candidates: NetflixCandidate[],
  research?: NetflixResearch,
): NetflixSuggestion[] {
  const matches = (value as { matches?: unknown } | null)?.matches;
  if (!Array.isArray(matches) || matches.length > pending(group).length)
    throw new Error("AI returned an invalid list of suggestions.");
  const byTitle = new Map<string, string>();
  const seen = new Set<number>();
  const suggestions: NetflixSuggestion[] = [];
  for (const match of matches) {
    if (
      !match ||
      !Number.isSafeInteger(match.record) ||
      seen.has(match.record) ||
      !pending(group).some((e) => e.index === match.record)
    )
      throw new Error("AI returned an unknown or repeated viewing record.");
    seen.add(match.record);
    if (match.candidate === null) continue;
    const candidate = allowed(group, match.record, candidates, research).find(
      (c) => c.key === match.candidate,
    );
    if (
      !candidate ||
      !validIdentity(candidate.identity) ||
      typeof match.reason !== "string" ||
      !match.reason.trim() ||
      match.reason.length > 500
    )
      throw new Error(
        "AI suggested an unverified or ambiguous catalog match. Use Change " +
          "match for this record.",
      );
    const title = group.entries.find((e) => e.index === match.record)!.value.row
      .title;
    const parsed = parseMediaTitle(title);
    const numberingChanged =
      (parsed.episode !== undefined &&
        candidate.identity.episode !== parsed.episode) ||
      (parsed.season !== undefined &&
        candidate.identity.season !== parsed.season);
    if (byTitle.has(title) && byTitle.get(title) !== candidate.key)
      throw new Error("AI returned conflicting matches for the same title.");
    byTitle.set(title, candidate.key);
    const evidence = sourceEvidence(title, candidate, match.evidence, research);
    if (!evidence.length) continue;
    const sources = research!.sources.filter((s) =>
      evidence.some((e) => e.url === s.url),
    );
    const id = candidate.identity;
    suggestions.push({
      index: match.record,
      identity: candidate.identity,
      episodeTitle: candidate.episodeTitle,
      year: candidate.year,
      reason: match.reason,
      evidence,
      numberingChanged,
      sources,
      overview: candidate.overview,
      airDate: candidate.airDate,
      sourceUrl:
        candidate.identity.mediaType === "tv"
          ? `https://www.themoviedb.org/tv/${id.tmdbId}` +
            `/season/${id.season}/episode/${id.episode}`
          : `https://www.themoviedb.org/movie/${candidate.identity.tmdbId}`,
    });
  }
  return suggestions;
}
