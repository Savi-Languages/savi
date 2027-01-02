// Display names for library episodes. Stored titles come from streaming-site
// subtitle-track names and can carry cruft ("S01E15 Episode 15 - es - Spanish
// (Latin America) [CC].nfimsc"); the show lives in the library id's folder
// component ("Go Live Your Way/S01E15 …"). These helpers are pure display
// derivations — stored metadata is never rewritten.
import { legacyNetflixShowId } from "./showAliases";

/** The capture-side placeholder folder for shows we couldn't identify. */
const UNKNOWN_SHOW = "unknown show";

/** The episode's show: the VERBATIM captured name when the daemon knows it
 *  ("Go! Live Your Way"), else the id's (sanitized) folder component. Null
 *  for flat/legacy ids and the "Unknown Show" placeholder. */
export function showOf(ep: {
  id: string;
  show?: string | null;
}): string | null {
  const verbatim = ep.show?.trim();
  if (
    verbatim !== undefined &&
    verbatim.length > 0 &&
    verbatim.toLowerCase() !== UNKNOWN_SHOW
  ) {
    return verbatim;
  }
  const slash = ep.id.indexOf("/");
  if (slash <= 0) return null;
  const show = ep.id.slice(0, slash).trim();
  if (show.length === 0 || show.toLowerCase() === UNKNOWN_SHOW) return null;
  return show;
}

/** The id's (sanitized) show folder — identical for an episode and its Drive
 *  copy. The NAME-level grouping fallback. */
export function showKeyOf(ep: { id: string }): string | null {
  const slash = ep.id.indexOf("/");
  if (slash <= 0) return null;
  const key = ep.id.slice(0, slash).trim();
  if (key.length === 0 || key.toLowerCase() === UNKNOWN_SHOW) return null;
  return key;
}

export interface ShowGroups {
  /** Group key for an episode, or null when it belongs to no show. */
  keyFor(ep: ShowGroupEpisode): string | null;
  /** The group's display label for this episode — the freshest verbatim show
   *  name any member carries — or null when it belongs to no group. Rows use
   *  it so pre-rename and Drive-only episodes display the latest-read name. */
  labelFor(ep: ShowGroupEpisode): string | null;
  /** Distinct groups, label-sorted: [key, display label]. */
  options: Array<[string, string]>;
}

type ShowGroupEpisode = {
  id: string;
  title?: string;
  show?: string | null;
  showId?: string | null;
  captureId?: string | null;
};

// Older captures sometimes kept only the original subtitle filename. Infer a
// series only from a numbered episode followed entirely by track metadata.
// Real titles (including their hyphens), films and unrelated suffixes survive.
function capturedSeries(title?: string): string | null {
  if (!title) return null;
  const match = cleanTitle(title).match(
    /^(.+?)[\s._-]+S\d{1,3}E\d{1,4}[\s._-]+(.+)$/i,
  );
  if (!match) return null;
  if (!isTrackMetadata(match[2])) return null;
  return match[1].replace(/[._]+/g, " ").trim() || null;
}

function isTrackMetadata(value: string) {
  const tags = value.toLowerCase().split(/[\s._-]+/);
  return tags.includes("netflix") && tags.every((t) => TRACK_TAGS.has(t));
}

const TRACK_TAGS = new Set([
  "netflix",
  "ja",
  "japanese",
  "es",
  "spanish",
  "en",
  "english",
  "cc",
  "sdh",
]);

/**
 * Show grouping for the library filter. Keys prefer the STABLE platform
 * `showId` (display names drift when e.g. the Netflix profile language
 * changes); episodes without one (older captures, Drive copies, sites with
 * no id) key by their sanitized show folder — and when any episode ties a
 * folder to a `showId`, that folder ALIASES to the id, so pre-showId
 * episodes of the same show land in the same group. Labels use the verbatim
 * captured name where known.
 */
export function showGroups(episodes: ShowGroupEpisode[]): ShowGroups {
  // Folder → showId aliases, from episodes that carry both.
  const aliases = new Map<string, Set<string>>();
  for (const ep of episodes) {
    const folder = showKeyOf(ep);
    const showId = ep.showId?.trim();
    if (folder !== null && showId) {
      const ids = aliases.get(folder) ?? new Set<string>();
      ids.add(showId);
      aliases.set(folder, ids);
    }
  }
  const folderId = (folder: string): string | null => {
    const ids = aliases.get(folder);
    return ids?.size === 1 ? [...ids][0] : null;
  };
  // Explicit metadata is authoritative. Reviewed catalog aliases repair only
  // legacy Netflix rows; inferred IDs never propagate to unrelated platforms.
  const stableId = (ep: ShowGroupEpisode) =>
    ep.showId?.trim() || legacyNetflixShowId(ep);

  // Drive restores and legacy imports may keep a flat id while retaining the
  // show name. Join them to a uniquely identified show; never guess between
  // different adaptations with the same label.
  const namedKeys = new Map<string, Set<string>>();
  for (const ep of episodes) {
    const name = (showOf(ep) ?? capturedSeries(ep.title))?.toLocaleLowerCase();
    const folder = showKeyOf(ep);
    // Do not teach the generic name fallback a catalog inference: a flat
    // YouTube/podcast recording with this title is not necessarily this series.
    const key =
      ep.showId?.trim() || (folder ? (folderId(folder) ?? folder) : null);
    if (name && key) {
      const keys = namedKeys.get(name) ?? new Set<string>();
      keys.add(key);
      namedKeys.set(name, keys);
    }
  }

  const keyFor = (ep: ShowGroupEpisode): string | null => {
    const showId = stableId(ep);
    if (showId) return showId;
    const folder = showKeyOf(ep);
    if (folder !== null) return folderId(folder) ?? folder;
    const name = showOf(ep) ?? capturedSeries(ep.title);
    if (!name) return null;
    const keys = namedKeys.get(name.toLocaleLowerCase());
    return keys?.size === 1
      ? [...keys][0]
      : `legacy-show:${name.toLocaleLowerCase()}`;
  };

  // Best label per group, by precedence: a verbatim name from a showId-bearing
  // episode (a capture that read the show's CURRENT display name — the daemon
  // keeps these in sync at the latest-read name) beats a plain verbatim name,
  // which beats a sanitized folder label.
  const labels = new Map<string, string>();
  const ranks = new Map<string, number>();
  for (const ep of episodes) {
    const key = keyFor(ep);
    if (key === null) continue;
    const stored = showOf(ep);
    const label = stored ?? capturedSeries(ep.title);
    const verbatim = stored !== null && stored !== showKeyOf(ep);
    const rank = verbatim ? (ep.showId?.trim() ? 2 : 1) : 0;
    if (!labels.has(key) || rank > (ranks.get(key) ?? 0)) {
      labels.set(key, label ?? showKeyOf(ep) ?? key);
      ranks.set(key, rank);
    }
  }

  const labelFor = (ep: ShowGroupEpisode): string | null => {
    const key = keyFor(ep);
    return key === null ? null : (labels.get(key) ?? null);
  };

  const options: Array<[string, string]> = [...labels.entries()].sort((a, b) =>
    a[1].localeCompare(b[1]),
  );
  return { keyFor, labelFor, options };
}

// Trailing subtitle-container extension (incl. Netflix's .nfimsc IMSC files).
const EXTENSION_TAIL = /\.(?:srt|vtt|ass|ssa|sub|ttml|dfxp|nfimsc)$/i;
// Netflix-style track-label tail: " - es - Spanish (Latin America) [CC]".
// Anchored on the " - xx - " language-code segment so a real title's dashes
// are never eaten.
const TRACK_LABEL_TAIL = /\s+-\s+[A-Za-z]{2,3}(?:-[A-Za-z]{2,4})?\s+-\s+[^-]*$/;
// A bare parenthesized language label, optionally followed by [CC].
const LANGUAGE_TAIL = /\s*\([A-Za-z][A-Za-z ]*\)\s*(?:\[CC\])?$/;
// The canonical season/episode marker.
const SEASON_EPISODE = /(?:^|[^a-z0-9])S(\d{1,3})E(\d{1,4})(?![a-z0-9])/i;

/** The title minus subtitle-file cruft; the raw title when stripping would
 *  leave nothing. */
export function cleanTitle(title: string): string {
  const cleaned = title
    .replace(EXTENSION_TAIL, "")
    .replace(TRACK_LABEL_TAIL, "")
    .replace(LANGUAGE_TAIL, "")
    .trim();
  return cleaned.length > 0 ? cleaned : title.trim();
}

/** The human display name: "<Show> S01E15" when both the show and a
 *  season/episode marker are known; otherwise the best available parts.
 *  `showOverride` (e.g. the group's freshest label from [`showGroups`])
 *  replaces the episode's own show so a renamed show reads uniformly. */
export function displayTitle(
  ep: { id: string; title: string; show?: string | null },
  showOverride?: string | null,
): string {
  const show = showOverride?.trim() || showOf(ep) || capturedSeries(ep.title);
  const cleaned = cleanTitle(ep.title);
  const marker = cleaned.match(SEASON_EPISODE);

  if (show !== null && marker !== null) {
    return `${show} S${marker[1]}E${marker[2]}`;
  }
  if (show !== null && !cleaned.toLowerCase().startsWith(show.toLowerCase())) {
    return `${show} — ${cleaned}`;
  }
  return cleaned;
}

/** The episode's own name, without its show (SV-22): inside a show's list the
 *  show is already the page title, so "GO! Vive a tu manera S01E11" repeated
 *  on every row is pure noise. "S01E11" when the marker parses; otherwise the
 *  cleaned title minus a leading show prefix; never empty. */
export function episodeLabel(ep: {
  id: string;
  title: string;
  show?: string | null;
}): string {
  const cleaned = cleanTitle(ep.title);
  const marker = cleaned.match(SEASON_EPISODE);
  if (marker !== null) {
    return `S${marker[1]}E${marker[2]}`;
  }
  const show = showOf(ep);
  if (show !== null && cleaned.toLowerCase().startsWith(show.toLowerCase())) {
    const rest = cleaned
      .slice(show.length)
      .replace(/^[\s—–:-]+/, "")
      .trim();
    if (rest.length > 0) return rest;
  }
  return cleaned;
}

/** "Latest episodes first" (the SV-22 spec): **newest episode number first**.
 *
 *  The first cut of this sorted by capture time (sidecar mtime) — which
 *  scrambled real libraries, because mtime moves on every rebuild, take
 *  merge, and Drive restore, none of which are "when you watched it". The
 *  founder hit exactly that: S02E10 wedged between S02E07 and S02E08. Episode
 *  numbers are the one ordering that survives file churn, so they lead;
 *  capture time is only the fallback for markerless episodes (dated before
 *  undated — a missing date must not read as "brand new"). */
export function compareEpisodesLatestFirst(
  a: { id: string; title: string; createdAtMs?: number | null },
  b: { id: string; title: string; createdAtMs?: number | null },
): number {
  const am = cleanTitle(a.title).match(SEASON_EPISODE);
  const bm = cleanTitle(b.title).match(SEASON_EPISODE);
  if (am !== null && bm !== null) {
    const bySeason = Number(bm[1]) - Number(am[1]);
    if (bySeason !== 0) return bySeason;
    const byEpisode = Number(bm[2]) - Number(am[2]);
    if (byEpisode !== 0) return byEpisode;
    return 0;
  }
  // Numbered episodes above the markerless stragglers.
  if (am !== null) return -1;
  if (bm !== null) return 1;

  const aAt = a.createdAtMs ?? null;
  const bAt = b.createdAtMs ?? null;
  if (aAt !== null && bAt !== null && aAt !== bAt) return bAt - aAt;
  if (aAt !== null && bAt === null) return -1;
  if (aAt === null && bAt !== null) return 1;
  // Stable, deterministic tail for markerless, undated legacy ids.
  return b.id.localeCompare(a.id);
}

// Readable labels are also searchable. Preserve the raw code for options,
// accessibility and people who search by the captured filename.
export function episodeNumbers(label: string) {
  const code = /^S(\d+)E(\d+)$/i.exec(label);
  return {
    number: code ? "Episode " + Number(code[2]) : "",
    season: code ? "Season " + Number(code[1]) : "",
    firstSeason: code !== null && Number(code[1]) === 1,
  };
}

// Platform metadata is not an episode title. Keep genuine titles intact,
// including titles containing a platform name or multiple hyphens.
export function episodeSubtitle(label: string, title: string) {
  if (!/^S\d+E\d+$/i.test(label)) return;
  const match = cleanTitle(title).match(
    /(?:^|[^a-z0-9])(S\d+E\d+)\s*[-–—:·]\s*(.+)$/i,
  );
  if (!match || match[1].toLowerCase() !== label.toLowerCase()) return;
  if (!isTrackMetadata(match[2])) return match[2];
}
