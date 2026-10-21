// Turning a review card's provenance string back into the sentence the word
// was heard in.
//
// The cloud sends a POINTER (`episode:<id>:line:<n>`), never the text. The
// text lives in the episode sidecar, which this package already fetches for
// playback — from the daemon on desktop, from Drive on web (`resolveSidecar`).
// So the same code path serves both hosts, and the cloud never has to store
// transcript snippets (hard constraint #2) to make this work.
//
// Everything here degrades to "no line" rather than throwing: an ambient
// encounter has no line by nature, a deleted episode has no sidecar, and a
// web client only has episodes the user synced to Drive. A card without its
// line is still a perfectly good card.

import { resolveSidecar } from "./audioSource";
import type { LibraryEpisode } from "./driveLibrary";
import type { Sidecar } from "./types";

/**
 * A parsed encounter provenance. TWO shapes reach here, written by different
 * capture paths, and they address a line in genuinely different ways:
 *
 * - `episode:<libraryId>:line:<n>` — the re-listen player and the daemon's
 *   own line routes. Keyed by LIBRARY id and original line index.
 * - `watch:<platformId>:<lineStartMs>` — the extension, live while watching.
 *   At that moment there is no library episode yet (the capture has not been
 *   condensed), so it can only name the PLATFORM id and the line's media time.
 *
 * The second is the overwhelming majority of a watcher's history, so handling
 * only the first — as the initial cut did — leaves the line blank on nearly
 * every card.
 */
export type EncounterRef =
  | { kind: "library"; episodeId: string; lineIndex: number }
  | { kind: "watch"; platformId: string; lineStartMs: number };

/**
 * Mirror of the daemon's `capture::safe` — how a platform episode id becomes
 * the capture id a library episode carries. `netflix:80220493` →
 * `netflix_80220493`. Kept in sync by
 * `capture_ids_match_the_daemons_safe_transform`.
 */
export function captureIdOf(platformId: string): string {
  return platformId.replace(/[^A-Za-z0-9.\-_]+/g, "_");
}

/** Parse an encounter `source`, or `null` when it addresses no line. */
export function parseLineRef(source: string | undefined | null): EncounterRef | null {
  if (!source) return null;

  if (source.startsWith("episode:")) {
    // The library id contains colons and slashes (`Mi Show/S01E03`), so anchor
    // on the `:line:` suffix rather than splitting on `:`, which would
    // truncate half the library.
    const marker = source.lastIndexOf(":line:");
    if (marker < 0) return null;
    const episodeId = source.slice("episode:".length, marker);
    const lineIndex = Number(source.slice(marker + ":line:".length));
    if (!episodeId || !Number.isInteger(lineIndex) || lineIndex < 0) return null;
    return { kind: "library", episodeId, lineIndex };
  }

  if (source.startsWith("watch:")) {
    // `watch:netflix:80220493:412000` — the platform id itself contains a
    // colon, so the LAST segment is the time and everything before it is the
    // id.
    const marker = source.lastIndexOf(":");
    if (marker <= "watch:".length - 1) return null;
    const platformId = source.slice("watch:".length, marker);
    const lineStartMs = Number(source.slice(marker + 1));
    if (!platformId || !Number.isFinite(lineStartMs) || lineStartMs < 0) return null;
    return { kind: "watch", platformId, lineStartMs };
  }

  return null; // `ambient:Spotify` and anything else addresses no line
}

/**
 * Sidecars for a review session, fetched once each.
 *
 * A session of 20 cards typically spans a handful of episodes, and each
 * sidecar is a whole episode's subtitles — so fetching per card would refetch
 * the same file up to 20 times, over Drive on web. Failures are cached too:
 * a deleted episode must not be retried once per card.
 */
export class SidecarCache {
  private readonly pending = new Map<string, Promise<Sidecar | null>>();

  constructor(private readonly episodes: readonly LibraryEpisode[]) {}

  /** Resolve a ref to its episode: by library id, or by capture id for a
   *  `watch:` ref, which only knows the platform id. */
  episodeFor(ref: EncounterRef): LibraryEpisode | undefined {
    if (ref.kind === "library") return this.episodes.find((e) => e.id === ref.episodeId);
    const captureId = captureIdOf(ref.platformId);
    return this.episodes.find((e) => e.captureId === captureId);
  }

  get(ref: EncounterRef): Promise<Sidecar | null> {
    const episode = this.episodeFor(ref);
    const key = episode?.id ?? `?${JSON.stringify(ref)}`;
    const hit = this.pending.get(key);
    if (hit) return hit;
    const task: Promise<Sidecar | null> = episode
      ? resolveSidecar(episode).catch(() => null)
      : Promise.resolve(null);
    this.pending.set(key, task);
    return task;
  }
}

/** A resolved line: its text, plus everything needed to play the REAL audio
 *  for it rather than synthesising speech — the condensed-timeline bounds and
 *  the episode to range-fetch from. */
export interface ResolvedLine {
  sourceStartMs?: number;
  text: string;
  startMs: number;
  endMs: number;
  episode: LibraryEpisode;
}

/**
 * The line a card was met in, or `null` when it cannot be resolved.
 *
 * A `watch:` ref names a media time rather than a line index, so it matches on
 * `sourceStartMs` — the line's position in the ORIGINAL video, which the
 * sidecar preserves precisely so post-condense timings can be traced back.
 * Exact equality is right: both numbers originate from the same subtitle
 * track, so a near-miss means a different line, not a rounding error.
 */
export async function resolveEncounterLine(
  source: string | undefined | null,
  cache: SidecarCache,
): Promise<ResolvedLine | null> {
  const ref = parseLineRef(source);
  if (!ref) return null;
  const episode = cache.episodeFor(ref);
  const sidecar = await cache.get(ref);
  const line = sidecar?.lines?.find((l) =>
    // Match on `index`, NOT array position. A condensed episode's sidecar
    // holds only the lines that survived the cut, each carrying its ORIGINAL
    // index — which is what the encounter recorded. Using the position would
    // return a different sentence on every condensed episode, silently.
    ref.kind === "library" ? l.index === ref.lineIndex : l.sourceStartMs === ref.lineStartMs,
  );
  const text = line?.text;
  if (!line || !episode || typeof text !== "string" || !text.trim()) return null;
  return { text, startMs: line.startMs, endMs: line.endMs, sourceStartMs: line.sourceStartMs, episode };
}

/**
 * Split a line around the encountered surface so the caller can emphasise it,
 * as `[before, match, after]`. Returns `null` when the surface is not present
 * — subtitles get re-cased and re-punctuated, and a wrong highlight is worse
 * than none.
 *
 * Case-insensitive because a sentence-initial `Mía` is the same form as `mía`;
 * accents are NOT folded, since in Spanish they distinguish real words
 * (`el`/`él`, `mas`/`más`) and folding them would highlight the wrong token.
 */
export function splitAroundSurface(
  line: string,
  surface: string,
): [string, string, string] | null {
  if (!surface) return null;
  const at = line.toLocaleLowerCase().indexOf(surface.toLocaleLowerCase());
  if (at < 0) return null;
  return [line.slice(0, at), line.slice(at, at + surface.length), line.slice(at + surface.length)];
}
