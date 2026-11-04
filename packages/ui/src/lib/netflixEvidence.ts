import { parseMediaTitle } from "./mediaIdentity";
import type { NetflixCandidate, NetflixResearch } from "./netflixAi";

export interface EvidenceQuote {
  url: string;
  quote: string;
}
const words = (text: string) =>
  text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
const includes = (text: string, value: string) =>
  !!words(value) && ` ${words(text)} `.includes(` ${words(value)} `);
const spaces = (text: string) => text.replace(/\s+/g, " ").trim();

/** A necessary evidence check, not a claim that textual co-occurrence proves a
 * match. A separate skeptical model review follows; humans still choose Apply.
 * Only provider-returned excerpts count, never generated research prose.
 */
export function sourceEvidence(
  rawTitle: string,
  candidate: NetflixCandidate,
  value: unknown,
  research?: NetflixResearch,
): EvidenceQuote[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > 3) return [];
  const parsed = parseMediaTitle(rawTitle);
  const alias =
    parsed.episodeTitle ??
    (parsed.episode === undefined && candidate.identity.mediaType === "tv"
      ? rawTitle.split(": ").slice(-1)[0]
      : undefined);
  const changed =
    (parsed.episode !== undefined &&
      parsed.episode !== candidate.identity.episode) ||
    (parsed.season !== undefined &&
      parsed.season !== candidate.identity.season);
  const out: EvidenceQuote[] = [];
  for (const proof of value) {
    if (
      !proof ||
      typeof proof.url !== "string" ||
      typeof proof.quote !== "string" ||
      proof.quote.trim().length < 12 ||
      proof.quote.length > 600
    )
      return [];
    if (alias && !includes(proof.quote, alias)) return [];
    if (
      candidate.identity.mediaType === "tv" &&
      !new RegExp(
        `(?:^|[^0-9])0*${candidate.identity.episode}(?:$|[^0-9])`,
      ).test(proof.quote)
    )
      return [];
    const source = research?.sources.find((s) => s.url === proof.url);
    if (
      !source?.content ||
      !spaces(source.content).includes(spaces(proof.quote))
    )
      return [];
    if (!includes(source.title + " " + proof.quote, candidate.identity.title))
      return [];
    if (
      !includes(parsed.title, candidate.identity.title) &&
      !includes(source.title + " " + proof.quote, parsed.title)
    )
      return [];
    if (candidate.identity.mediaType === "movie") {
      if (
        !includes(proof.quote, rawTitle) ||
        !candidate.year ||
        !new RegExp(`\\b${candidate.year}\\b`).test(proof.quote)
      )
        return [];
    } else {
      // Do not join scattered excerpts or neighboring episode descriptions to
      // manufacture a correspondence for a short title such as "Cause".
      const statements: string[] = proof.quote.split(
        /\[\.\.\.\]|(?<=[.!?])\s+(?=[A-Z])/u,
      );
      const pageSeasons = [
        ...source.title.matchAll(/\bSeason\s*(\d+)\b/gi),
      ].map((m) => +m[1]);
      const supported = statements.some((statement) => {
        if (alias && !includes(statement, alias)) return false;
        // A season-specific page may present aliases in a Markdown table.
        // Read only a single row under an explicit overall/in-season schema;
        // never confuse its first (absolute) number with the season episode.
        const tableRow = statement
          .trim()
          .match(/^\|\s*\d+\s*\|\s*(\d+)\s*\|\s*([^|]+)\|[^\n]*$/);
        if (
          !changed &&
          tableRow &&
          alias &&
          includes(tableRow[2], alias) &&
          candidate.episodeTitle &&
          includes(tableRow[2], candidate.episodeTitle) &&
          pageSeasons.length === 1 &&
          pageSeasons[0] === candidate.identity.season &&
          /\|\s*No\. overall\s*\|\s*No\. in season\s*\|\s*Title\b/i.test(
            source.content!,
          )
        ) {
          return +tableRow[1] === candidate.identity.episode;
        }
        const compact = [
          ...statement.matchAll(/\bS(\d+)\s*[.]?E(\d+)\b/gi),
          ...statement.matchAll(/\b(\d{1,2})x(\d{1,3})\b/gi),
        ];
        const episodes = [
          ...compact.map((m) => +m[2]),
          ...[
            ...statement.matchAll(/(?:\bEpisode\b|\bEp\.?|#)\s*(\d+)\b/gi),
          ].map((m) => +m[1]),
        ];
        const seasons = [
          ...pageSeasons,
          ...compact.map((m) => +m[1]),
          ...[...statement.matchAll(/\bSeason\s*(\d+)\b/gi)].map((m) => +m[1]),
        ];
        if (
          !episodes.includes(candidate.identity.episode!) ||
          !seasons.includes(candidate.identity.season!)
        )
          return false;
        if (!changed)
          return (
            episodes.every((n) => n === candidate.identity.episode) &&
            seasons.every((n) => n === candidate.identity.season)
          );
        // A numbering change requires the source to explicitly discuss both
        // systems. Split/combined records cannot be represented by this model.
        return (
          /\bNetflix\b/i.test(statement) &&
          /\b(?:TMDB|catalog)\b/i.test(statement) &&
          (parsed.episode === undefined || episodes.includes(parsed.episode)) &&
          (parsed.season === undefined || seasons.includes(parsed.season)) &&
          !/\b(?:parts?|split|combined|compilation)\b/i.test(statement)
        );
      });
      if (!supported) return [];
    }
    out.push({ url: proof.url, quote: proof.quote.trim() });
  }
  return out;
}

/** Extract literal passages before asking the model to choose evidence. This
 * prevents quote-copying errors from turning valid source rows into
 * fabrications. Options are still checked against each record and candidate
 * before use.
 */
export function sourcePassages(research: NetflixResearch): EvidenceQuote[] {
  const passages: EvidenceQuote[] = [];
  for (const source of research.sources) {
    if (!source.content) continue;
    const lines = source.content.split("\n");
    const quotes = new Set<string>();
    for (let i = 0; i < lines.length; i++) {
      for (let count = 1; count <= 3 && i + count <= lines.length; count++) {
        const quote = lines
          .slice(i, i + count)
          .join("\n")
          .trim();
        if (quote.length >= 12 && quote.length <= 600) quotes.add(quote);
      }
    }
    for (const quote of source.content.split(/(?<=[.!?])\s+(?=[A-Z])/u)) {
      if (quote.trim().length >= 12 && quote.length <= 600)
        quotes.add(quote.trim());
    }
    for (const quote of [...quotes].slice(0, 300))
      passages.push({ url: source.url, quote });
  }
  return passages;
}
