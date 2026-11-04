import type { ApiClient } from "./api";
import type { SettingsResponse } from "./types";

/** `Show / S1:E2 Title`, in the shapes the extension actually sends:
 *  a slash, a colon or a space before the season, and an optional
 *  colon between season and episode. */
const SEASON_EPISODE = new RegExp(
  "^(.*?)\\s*(?:\\/|:\\s*|\\s)" +
    "S\\s*(\\d{1,2})\\s*:?\\s*E\\s*(\\d{1,3})" +
    "(?:\\b|\\s)(.*)$",
  "i",
);

export interface MediaIdentity {
  mediaType: "tv" | "movie";
  tmdbId: number;
  season?: number;
  episode?: number;
  title: string;
  runtimeMinutes?: number | null;
}
export interface ParsedMediaTitle {
  title: string;
  season?: number;
  episode?: number;
  episodeTitle?: string;
}
const normalized = (s: string) =>
  s.normalize("NFKC").trim().toLocaleLowerCase();

/**
 * Parse only anchored locale labels. Digits in titles are never episode
 * numbers.
 */
export function parseMediaTitle(raw: string): ParsedMediaTitle {
  const title = raw.normalize("NFKC").trim();
  const compact = SEASON_EPISODE.exec(title);
  if (compact?.[1])
    return {
      title: compact[1].trim(),
      season: +compact[2],
      episode: +compact[3],
      episodeTitle: undefined,
    };
  const parts = title.split(/:\s+/);
  for (let i = parts.length - 2; i >= 1; i--) {
    const season = /^(?:Season|Temporada|シーズン)\s*(\d+)$/i.exec(parts[i]);
    if (!season) continue;
    const tail = parts.slice(i + 1).join(": ");
    const episode = /^(?:Episode|Episodio|エピソード)\s*(\d+)(?:\s.*)?$/i.exec(
      tail,
    );
    return {
      title: parts.slice(0, i).join(": "),
      season: +season[1],
      ...(episode
        ? { episode: +episode[1], episodeTitle: undefined }
        : { episodeTitle: tail }),
    };
  }
  const episodeOnly =
    /^(.*):\s*(?:Episode|Episodio|エピソード)\s*#?\s*(\d+)$/i.exec(title);
  if (episodeOnly?.[1])
    return { title: episodeOnly[1].trim(), episode: +episodeOnly[2] };
  return { title };
}

export function mediaKey(
  m: Pick<MediaIdentity, "mediaType" | "tmdbId" | "season" | "episode">,
): string {
  return m.mediaType === "movie"
    ? `movie:${m.tmdbId}`
    : `tv:${m.tmdbId}:S${m.season}E${m.episode}`;
}
export function validIdentity(value: unknown): value is MediaIdentity {
  if (!value || typeof value !== "object") return false;
  const m = value as MediaIdentity;
  return (
    typeof m.title === "string" &&
    m.title.length > 0 &&
    Number.isSafeInteger(m.tmdbId) &&
    m.tmdbId > 0 &&
    (m.mediaType === "movie" ||
      (m.mediaType === "tv" &&
        Number.isSafeInteger(m.season) &&
        m.season! >= 0 &&
        Number.isSafeInteger(m.episode) &&
        m.episode! > 0))
  );
}

/**
 * One independently writable mapping per source, below the settings key's
 * 64-char limit.
 */
export async function identitySettingKey(source: string): Promise<string> {
  const hash = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(source),
  );
  return `mediaIdentity.${Array.from(new Uint8Array(hash))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("")
    .slice(0, 48)}`;
}
export async function readIdentity(
  settings: SettingsResponse["settings"],
  source: string,
): Promise<MediaIdentity | null> {
  const key = (await identitySettingKey(source)).split(".")[1];
  const entries = settings.mediaIdentity?.value as
    Record<string, unknown> | undefined;
  const record = entries?.[key] as
    { source?: string; schema?: number; identity?: unknown } | undefined;
  return record?.schema === 1 &&
    record.source === source &&
    validIdentity(record.identity)
    ? record.identity
    : null;
}
export async function saveIdentity(
  api: Pick<ApiClient, "putSetting">,
  source: string,
  identity: MediaIdentity,
): Promise<MediaIdentity> {
  if (!validIdentity(identity))
    throw new Error("Choose a valid movie or episode first.");
  const winner = await api.putSetting(
    await identitySettingKey(source),
    { schema: 1, source, identity },
    Date.now(),
  );
  const record = winner.value as {
    schema?: number;
    source?: string;
    identity?: unknown;
  };
  if (
    record?.schema !== 1 ||
    record.source !== source ||
    !validIdentity(record.identity)
  )
    throw new Error("Saved media mapping is invalid. Reload and try again.");
  return record.identity;
}

export interface MediaHit {
  tmdbId: number;
  title: string;
  year?: number | null;
}
export interface IdentitySeason {
  show: { title: string; seasonCount?: number };
  season: {
    episodes: {
      episodeNumber: number;
      name?: string | null;
      runtimeMinutes?: number | null;
    }[];
  };
}
export function searchIdentity(
  api: Pick<ApiClient, "getJson">,
  title: string,
  mediaType: "tv" | "movie",
): Promise<{ results: MediaHit[] }> {
  // The TV alias works both before and after PR #45. Movies require its media
  // API.
  return api.getJson(
    mediaType === "tv"
      ? `/v2/shows/search?query=${encodeURIComponent(title)}`
      : `/v2/media/search?type=movie&q=${encodeURIComponent(title)}`,
  );
}
export function identitySeason(
  api: Pick<ApiClient, "getJson">,
  tmdbId: number,
  season: number,
): Promise<IdentitySeason> {
  return api.getJson(`/v2/shows/${tmdbId}/season/${season}`);
}
export async function resolveIdentity(
  api: Pick<ApiClient, "getJson">,
  title: string,
): Promise<MediaIdentity | null> {
  const parsed = parseMediaTitle(title);
  const mediaType =
    parsed.season === undefined && parsed.episode === undefined
      ? "movie"
      : "tv";
  const hits = (
    await searchIdentity(api, parsed.title, mediaType)
  ).results.filter((hit) => normalized(hit.title) === normalized(parsed.title));
  if (hits.length !== 1) return null;
  const hit = hits[0];
  if (mediaType === "movie") {
    const movie = await api.getJson<{
      title: string;
      runtimeMinutes: number | null;
    }>(`/v2/media/movie/${hit.tmdbId}`);
    return {
      mediaType,
      tmdbId: hit.tmdbId,
      title: movie.title,
      runtimeMinutes: movie.runtimeMinutes,
    };
  }
  const seasonNumber = parsed.season ?? 1;
  const season = await identitySeason(api, hit.tmdbId, seasonNumber);
  // No season in Netflix's CSV is not permission to assume season 1 of a
  // multi-season show. Only an authoritative single-season result qualifies.
  if (parsed.season === undefined && season.show.seasonCount !== 1) return null;
  const episodes = season.season.episodes.filter((ep) =>
    parsed.episode !== undefined
      ? ep.episodeNumber === parsed.episode
      : !!parsed.episodeTitle &&
        !!ep.name &&
        normalized(ep.name) === normalized(parsed.episodeTitle),
  );
  if (episodes.length !== 1) return null;
  return {
    mediaType,
    tmdbId: hit.tmdbId,
    season: seasonNumber,
    episode: episodes[0].episodeNumber,
    title: season.show.title,
    runtimeMinutes: episodes[0].runtimeMinutes,
  };
}
