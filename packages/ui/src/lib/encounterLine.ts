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
import { guardAccount } from "./accountSubject";
import { api } from "./instances";
import { recordingSources } from "./recordingSources";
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
export function parseLineRef(
  source: string | undefined | null,
): EncounterRef | null {
  if (!source) return null;

  if (source.startsWith("episode:")) {
    // The library id contains colons and slashes (`Mi Show/S01E03`), so anchor
    // on the `:line:` suffix rather than splitting on `:`, which would
    // truncate half the library.
    const marker = source.lastIndexOf(":line:");
    if (marker < 0) return null;
    const episodeId = source.slice("episode:".length, marker);
    const suffix = source.slice(marker + ":line:".length);
    if (!/^\d+$/.test(suffix)) return null;
    const lineIndex = Number(suffix);
    if (!episodeId || !Number.isInteger(lineIndex) || lineIndex < 0)
      return null;
    return { kind: "library", episodeId, lineIndex };
  }

  if (source.startsWith("watch:")) {
    // `watch:netflix:80220493:412000` — the platform id itself contains a
    // colon, so the LAST segment is the time and everything before it is the
    // id.
    const marker = source.lastIndexOf(":");
    if (marker <= "watch:".length - 1) return null;
    const platformId = source.slice("watch:".length, marker);
    const suffix = source.slice(marker + 1);
    if (!suffix.trim()) return null;
    const lineStartMs = Number(suffix);
    if (!platformId || !Number.isFinite(lineStartMs) || lineStartMs < 0)
      return null;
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
interface RecordingTranscript {
  episode: LibraryEpisode;
  sidecar: Sidecar;
}

export class SidecarCache {
  private readonly pending = new Map<
    string,
    Promise<RecordingTranscript | null>
  >();
  private readonly transcripts = new Map<string, Promise<Sidecar | null>>();
  private readonly checkAccount = guardAccount(api);

  constructor(private readonly lang: string) {}

  async get(ref: EncounterRef): Promise<RecordingTranscript | null> {
    this.checkAccount();
    const episodeId = ref.kind === "library" ? ref.episodeId : ref.platformId;
    const captureId =
      ref.kind === "watch" ? captureIdOf(ref.platformId) : undefined;
    const key = JSON.stringify([episodeId, captureId]);
    let pending = this.pending.get(key);
    if (!pending) {
      pending = this.load(episodeId, captureId).catch(() => null);
      this.pending.set(key, pending);
    }
    const result = await pending;
    this.checkAccount();
    return result;
  }

  private async load(episodeId: string, captureId?: string) {
    this.checkAccount();
    const sources = recordingSources(episodeId, captureId, this.lang);
    for await (const episode of sources) {
      this.checkAccount();
      // A library ID and a watching timestamp can refer to the same recording.
      const key = JSON.stringify([
        episode.source,
        episode.id,
        episode.captureId,
        episode.drive?.sidecarFileId,
        episode.drive?.sidecarRevision,
      ]);
      let pending = this.transcripts.get(key);
      if (!pending) {
        pending = resolveSidecar(episode).catch(() => null);
        this.transcripts.set(key, pending);
      }
      const sidecar = await pending;
      this.checkAccount();
      if (sidecar) return { episode, sidecar };
    }
    return null;
  }
}

/** A resolved line: its text, plus everything needed to play the REAL audio
 *  for it rather than synthesising speech — the condensed-timeline bounds and
 *  the episode to range-fetch from. */
export interface ResolvedLine {
  context?: string[];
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
  const recording = await cache.get(ref).catch(() => null);
  if (!recording) return null;
  const { episode, sidecar } = recording;
  const line = sidecar.lines?.find((l) =>
    // Match on `index`, NOT array position. A condensed episode's sidecar
    // holds only the lines that survived the cut, each carrying its ORIGINAL
    // index — which is what the encounter recorded. Using the position would
    // return a different sentence on every condensed episode, silently.
    ref.kind === "library"
      ? l.index === ref.lineIndex
      : l.sourceStartMs === ref.lineStartMs,
  );
  const text = line?.text;
  if (!line || typeof text !== "string" || !text.trim()) return null;
  const i = sidecar.lines.indexOf(line);
  const context = sidecar.lines
    .slice(Math.max(0, i - 3), i + 4)
    .map((cue) => cue.text);
  return { text, startMs: line.startMs, endMs: line.endMs, episode, context };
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
  offset?: number,
): [string, string, string] | null {
  if (!surface) return null;
  const at =
    offset ?? line.toLocaleLowerCase().indexOf(surface.toLocaleLowerCase());
  if (
    offset !== undefined &&
    (!Number.isInteger(offset) || !line.startsWith(surface, offset))
  )
    return null;
  if (at < 0) return null;
  return [
    line.slice(0, at),
    line.slice(at, at + surface.length),
    line.slice(at + surface.length),
  ];
}
