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

/** A parsed `episode:<episodeId>:line:<n>` provenance string. */
export interface LineRef {
  episodeId: string;
  lineIndex: number;
}

/**
 * Parse an encounter `source` into an episode + line, or `null` when it does
 * not address one.
 *
 * The episode id itself contains colons and slashes (`Mi Show/S01E03`, or a
 * platform id like `netflix:80220493`), so this anchors on the `:line:` suffix
 * and treats everything between the `episode:` prefix and it as the id —
 * splitting on `:` would truncate half the library.
 */
export function parseLineRef(source: string | undefined | null): LineRef | null {
  if (!source || !source.startsWith("episode:")) return null;
  const marker = source.lastIndexOf(":line:");
  if (marker < 0) return null;
  const episodeId = source.slice("episode:".length, marker);
  const lineIndex = Number(source.slice(marker + ":line:".length));
  if (!episodeId || !Number.isInteger(lineIndex) || lineIndex < 0) return null;
  return { episodeId, lineIndex };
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

  get(episodeId: string): Promise<Sidecar | null> {
    const hit = this.pending.get(episodeId);
    if (hit) return hit;
    const episode = this.episodes.find((e) => e.id === episodeId);
    const task: Promise<Sidecar | null> = episode
      ? resolveSidecar(episode).catch(() => null)
      : Promise.resolve(null);
    this.pending.set(episodeId, task);
    return task;
  }
}

/** The line a card was met in, or `null` when it cannot be resolved. */
export async function resolveEncounterLine(
  source: string | undefined | null,
  cache: SidecarCache,
): Promise<string | null> {
  const ref = parseLineRef(source);
  if (!ref) return null;
  const sidecar = await cache.get(ref.episodeId);
  // Match on `index`, NOT array position. A condensed episode's sidecar holds
  // only the lines that survived the cut, each carrying its ORIGINAL index —
  // which is also what the encounter recorded. Using the position would return
  // a different sentence on every condensed episode, plausibly and silently.
  const text = sidecar?.lines?.find((l) => l.index === ref.lineIndex)?.text;
  return typeof text === "string" && text.trim() ? text : null;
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
