import type { ApiClient } from "./api";
import {
  identitySeason,
  mediaKey,
  parseMediaTitle,
  resolveIdentity,
  searchIdentity,
  type MediaHit,
  type MediaIdentity,
} from "./mediaIdentity";

/**
 * Formatting differences only, never edit distance or substring title matching.
 */
const key = (value: string) =>
  value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, "");
type Season = {
  seasonNumber: number;
  name?: string;
  episodeCount?: number;
  airDate?: string | null;
};
type Episode = {
  episodeNumber: number;
  name?: string | null;
  runtimeMinutes?: number | null;
  airDate?: string | null;
};
type Catalog = {
  show: {
    title: string;
    aliases?: string[];
    seasonCount?: number;
    seasons?: Season[];
  };
  season: { episodes: Episode[] };
};
type Query = {
  title: string;
  year?: number;
  season?: number;
  label?: string;
  episode?: number;
  episodeTitle?: string;
};
const MAX_SPLITS = 6;
const MAX_SEASONS = 20;

function roman(number: number): string {
  let result = "";
  for (const [value, digit] of [
    [10, "X"],
    [9, "IX"],
    [5, "V"],
    [4, "IV"],
    [1, "I"],
  ] as const) {
    while (number >= value) {
      result += digit;
      number -= value;
    }
  }
  return result;
}

function withYear(query: Query): Query {
  const match = /^(.*?)\s*\((\d{4})\)$/.exec(query.title);
  return match ? { ...query, title: match[1].trim(), year: +match[2] } : query;
}
function interpretations(raw: string): Query[] {
  const parsed = parseMediaTitle(raw);
  if (parsed.season !== undefined) return [withYear(parsed)];
  const parts = (parsed.episode !== undefined ? parsed.title : raw)
    .normalize("NFKC")
    .split(/:\s+/);
  if (parts.length > MAX_SPLITS + 1) return [];
  const queries: Query[] =
    parsed.episode !== undefined ? [withYear(parsed)] : [];
  for (
    let i = parts.length - 1;
    i >= Math.max(1, parts.length - MAX_SPLITS);
    i--
  ) {
    const title = parts.slice(0, i).join(": ");
    if (parsed.episode !== undefined)
      queries.push(
        withYear({
          title,
          episode: parsed.episode,
          label: parts.slice(i).join(": "),
        }),
      );
    else
      for (let j = i; j < parts.length; j++) {
        queries.push(
          withYear({
            title,
            episodeTitle: parts.slice(j).join(": "),
            label: parts.slice(i, j).join(": ") || undefined,
          }),
        );
      }
  }
  return queries;
}

/** A preview-scoped resolver: metadata requests and concurrent duplicates
 *  share promises.
 * Saved user mappings remain the caller's first choice. A failed candidate
 * lookup rejects the row rather than turning an incomplete shortlist into false
 * certainty.
 */
export function createNetflixResolver(
  api: Pick<ApiClient, "getJson">,
  confirmed: { title: string; identity: MediaIdentity }[] = [],
) {
  const choices = new Map<string, Set<number>>();
  for (const record of confirmed) {
    if (record.identity.mediaType !== "tv") continue;
    const parsed = parseMediaTitle(record.title);
    if (parsed.season === undefined && parsed.episode === undefined) continue;
    const name = key(parsed.title);
    if (!choices.has(name)) choices.set(name, new Set());
    choices.get(name)!.add(record.identity.tmdbId);
  }
  const requests = new Map<string, Promise<unknown>>();
  const cached = {
    getJson<T>(path: string): Promise<T> {
      if (!requests.has(path)) requests.set(path, api.getJson(path));
      return requests.get(path) as Promise<T>;
    },
  };
  const searches = new Map<string, Promise<MediaHit[]>>();
  async function candidates(title: string): Promise<MediaHit[]> {
    const normalized = key(title);
    if (!searches.has(normalized))
      searches.set(
        normalized,
        (async () => {
          // Prefix is retrieval only. Full title/alias equality is still
          // mandatory.
          const direct = (await searchIdentity(cached, title, "tv")).results;
          const prefix = title.split(/:\s+/)[0];
          const extra =
            prefix !== title
              ? (await searchIdentity(cached, prefix, "tv")).results
              : [];
          return [
            ...new Map(
              [...direct, ...extra].map((h) => [h.tmdbId, h]),
            ).values(),
          ].slice(0, 10);
        })(),
      );
    return searches.get(normalized)!;
  }
  return async (
    raw: string,
    watchedDate: string,
  ): Promise<MediaIdentity | null> => {
    const queries = interpretations(raw);
    if (!queries.length) return resolveIdentity(cached, raw);
    const matches = new Map<string, MediaIdentity>();
    let uncertainSeason = false;
    // A colon can also belong to a film title. Check the intact title only.
    if (
      parseMediaTitle(raw).episode === undefined &&
      parseMediaTitle(raw).season === undefined
    ) {
      const movie = await resolveIdentity(cached, raw);
      if (movie) matches.set(mediaKey(movie), movie);
    }
    for (const query of queries) {
      const chosen = choices.get(key(query.title));
      for (const hit of await candidates(query.title)) {
        if (chosen?.size === 1 && !chosen.has(hit.tmdbId)) continue;
        if (query.year !== undefined && hit.year !== query.year) continue;
        if (hit.year && hit.year > Number(watchedDate.slice(0, 4))) continue;
        let first: Catalog;
        try {
          first = (await identitySeason(cached, hit.tmdbId, 1)) as Catalog;
        } catch (error) {
          if (
            error &&
            typeof error === "object" &&
            "status" in error &&
            error.status === 404
          )
            continue;
          throw error;
        }
        if (
          first.show.seasons === undefined &&
          first.show.aliases === undefined
        )
          return resolveIdentity(cached, raw);
        const titles = [
          hit.title,
          first.show.title,
          ...(first.show.aliases ?? []),
        ];
        if (!titles.some((t) => key(t) === key(query.title))) continue;
        let seasons = first.show.seasons?.length
          ? first.show.seasons
          : first.show.seasonCount === 1
            ? [{ seasonNumber: 1 }]
            : [];
        seasons = seasons.filter(
          (s) =>
            s.episodeCount !== 0 && (!s.airDate || s.airDate <= watchedDate),
        );
        if (query.season !== undefined)
          seasons = seasons.filter((s) => s.seasonNumber === query.season);
        else if (query.label) {
          const numbered =
            /^(?:Season|Temporada|シーズン)\s*(\d+)(?:\s*[-(].*)?$/i.exec(
              query.label,
            );
          seasons = seasons.filter((s) =>
            numbered
              ? s.seasonNumber === +numbered[1]
              : (!!s.name &&
                  (key(s.name) === key(query.label!) ||
                    key(s.name) ===
                      key(query.label!.split(",").slice(-1)[0]))) ||
                titles.some(
                  (t) =>
                    key(query.label!) === key(`${t} ${s.seasonNumber}`) ||
                    (s.seasonNumber > 0 &&
                      s.seasonNumber <= 20 &&
                      key(query.label!) ===
                        key(`${t} ${roman(s.seasonNumber)}`)),
                ),
          );
        } else {
          seasons = seasons.filter((s) => s.seasonNumber > 0);
          // Episode 2 alone supplies no evidence to choose between aired
          // seasons.
          if (query.episode !== undefined && seasons.length !== 1) {
            if (seasons.length > 1) uncertainSeason = true;
            continue;
          }
        }
        if (seasons.length > MAX_SEASONS) {
          uncertainSeason = true;
          continue;
        }
        for (const season of seasons) {
          const detail =
            season.seasonNumber === 1
              ? first
              : ((await identitySeason(
                  cached,
                  hit.tmdbId,
                  season.seasonNumber,
                )) as Catalog);
          const episodes = detail.season.episodes.filter(
            (ep) =>
              (!ep.airDate || ep.airDate <= watchedDate) &&
              (query.episode !== undefined
                ? ep.episodeNumber === query.episode
                : !!ep.name &&
                  !!query.episodeTitle &&
                  key(ep.name) === key(query.episodeTitle)),
          );
          for (const ep of episodes) {
            const identity: MediaIdentity = {
              mediaType: "tv",
              tmdbId: hit.tmdbId,
              title: first.show.title,
              season: season.seasonNumber,
              episode: ep.episodeNumber,
              runtimeMinutes: ep.runtimeMinutes,
            };
            matches.set(mediaKey(identity), identity);
          }
        }
      }
    }
    return !uncertainSeason && matches.size === 1
      ? [...matches.values()][0]
      : null;
  };
}
