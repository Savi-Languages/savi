import { episodeRangeFetcher } from "./audioSource";
import { readEpisodeAudioMeta, fetchClip, isSupported, type ClipBytes, type EpisodeAudioMeta } from "./clipPlayback";
import type { ResolvedLine } from "./encounterLine";
import { daemonApi } from "./instances";
import { clipByteRange } from "./mp4Index";
import { hasNativePlayback } from "./playbackElement";

/** Account/session owned, never persisted. Only the visible card is prewarmed;
 * four short clips stay available for replay and Again. No full-file prefetch. */
export class TodayAudioCache {
  private readonly metadata = new Map<string, Promise<EpisodeAudioMeta | null>>();
  private readonly clips = new Map<string, Promise<ClipBytes | null>>();
  constructor(private readonly scope: string, private readonly sessionCurrent: () => boolean = () => true) {}

  async prepare(line: ResolvedLine, current: () => boolean = () => true): Promise<ClipBytes | null> {
    const guard = () => { if (!this.sessionCurrent()) throw new DOMException("Playback cancelled", "AbortError"); };
    const callerGuard = () => { guard(); if (!current()) throw new DOMException("Playback cancelled", "AbortError"); };
    callerGuard();
    if (hasNativePlayback() || !isSupported()) return null;
    if (!Number.isFinite(line.startMs) || !Number.isFinite(line.endMs) || line.startMs < 0 ||
        line.endMs <= line.startMs || line.endMs - line.startMs > 120_000) return null;
    const ep = line.episode;
    const key = JSON.stringify([this.scope, ep.source, ep.id, ep.captureId,
      ep.source === "daemon" ? daemonApi.baseUrl : ep.drive?.audioFileId,
      ep.drive?.audioRevision, ep.createdAtMs, ep.durationMs, ep.lineCount]);
    const source = episodeRangeFetcher(ep);
    const fetchRange: typeof source = async (start, end) => { guard(); const result = await source(start, end); guard(); return result; };
    const meta = await this.cached(this.metadata, key, 16, () => readEpisodeAudioMeta(fetchRange));
    callerGuard();
    if (!meta) return null;
    const range = clipByteRange(meta.index, meta.mediaEnd, line.startMs, line.endMs);
    // A malformed/oversized span should use the explicit-play fallback, never
    // silently download an episode while the learner reads a card.
    if (!range || range.end - range.start > 2 * 1024 * 1024) return null;
    const clip = await this.cached(this.clips, JSON.stringify([key, line.startMs, line.endMs]), 4,
      () => fetchClip(meta, fetchRange, line.startMs, line.endMs));
    callerGuard();
    return clip;
  }

  private cached<T>(cache: Map<string, Promise<T>>, key: string, limit: number, load: () => Promise<T>): Promise<T> {
    const hit = cache.get(key);
    if (hit) { cache.delete(key); cache.set(key, hit); return hit; }
    const task = load().catch(error => {
      if (cache.get(key) === task) cache.delete(key);
      throw error;
    });
    cache.set(key, task);
    while (cache.size > limit) cache.delete(cache.keys().next().value!);
    return task;
  }
}
