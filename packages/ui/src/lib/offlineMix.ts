import { episodeAssetKey } from "./useEpisodeAudio";
import { resolveSidecar, resolveAudioUrl } from "./audioSource";
import type { LibraryEpisode } from "./driveLibrary";
import { episodeSidecarDigest, readingDigest } from "./episodeReading";
import { isSpokenCaption } from "./captionDialogue";
import type { Sidecar } from "./types";
import type { WatchReviewItem } from "./watchReview";
import { matchesLanguage } from "./languageTag";
import { readingAccountScope } from "./readingRepository";

export type Clip = {
  source: string;
  start: number;
  end: number;
  saved: boolean;
};
export type Mix = {
  clips: Clip[];
  total: number;
  saved: number;
  missing: number;
};
export type Cursor = { index: number; offset: number };
export const lengthMs = (c: Clip) => c.end - c.start;
export const mixStorage = (owner: string, lang: string) =>
  JSON.stringify(["soak.mix.1", owner, lang]);
export function checkMix(owner: string) {
  if (readingAccountScope() !== owner)
    throw Error("Account changed. Reopen Downloads.");
}

export async function version(ep: LibraryEpisode, sidecar: Sidecar) {
  return readingDigest([
    episodeAssetKey(ep, "audio"),
    episodeAssetKey(ep, "sidecar"),
    ep.createdAtMs,
    await episodeSidecarDigest(sidecar),
  ]);
}
export type Copy = { ep: LibraryEpisode; sidecar: Sidecar; source: string };
export async function copies(
  episodes: LibraryEpisode[],
  owner: string,
  lang: string,
) {
  const ready: Copy[] = [];
  let failed = 0;
  for (const ep of episodes) {
    checkMix(owner);
    if (ep.playback !== "saved") {
      failed++;
      continue;
    }
    try {
      const sidecar = await resolveSidecar(ep);
      if (!matchesLanguage(ep.lang || sidecar.lang, lang)) continue;
      const source = await version(ep, sidecar);
      ready.push({ ep, source, sidecar });
    } catch {
      failed++;
    }
  }
  checkMix(owner);
  return { ready, failed };
}
export function candidates(
  downloads: Copy[],
  bookmarks: WatchReviewItem[],
  lang: string,
) {
  const ids = new Set<string>();
  const all: Clip[] = [];
  const eligible = bookmarks.filter((b) => matchesLanguage(b.lang, lang));
  for (const { ep, sidecar, source } of downloads) {
    const keys = new Set([ep.id, ep.captureId]);
    const matching = eligible.filter((b) => {
      const normalized = b.episodeId.replace(/[^a-zA-Z0-9._-]+/g, "_");
      return (
        b.textTiming !== "untimed" &&
        (keys.has(b.episodeId) ||
          (ep.captureId === normalized &&
            downloads.filter(
              (d) =>
                d.ep.id === b.episodeId ||
                d.ep.captureId === normalized ||
                d.ep.captureId === b.episodeId,
            ).length === 1))
      );
    });
    const exact = new Map<string, number>();
    const stamp = (ms: number, text: string) => JSON.stringify([ms, text]);
    for (const line of sidecar.lines) {
      const k = stamp(line.sourceStartMs, line.text);
      exact.set(k, (exact.get(k) ?? 0) + 1);
    }
    const saved = new Map<string, string[]>();
    for (const b of matching) {
      const k = stamp(b.lineStartMs, b.lineText);
      if (exact.get(k) !== 1) continue;
      const list = saved.get(k) ?? [];
      list.push(b.id);
      saved.set(k, list);
    }
    for (const line of sidecar.lines) {
      const { startMs: start, endMs: end } = line;
      if (
        !Number.isSafeInteger(start) ||
        !Number.isSafeInteger(end) ||
        start < 0 ||
        end <= start ||
        !isSpokenCaption(line.text, lang)
      )
        continue;
      const matched = saved.get(stamp(line.sourceStartMs, line.text));
      matched?.forEach((id) => ids.add(id));
      all.push({ source, start, end, saved: !!matched });
    }
  }
  return { all, missing: eligible.filter((b) => !ids.has(b.id)).length };
}

// Merge intersecting intervals within a single verified revision. Allocate
// whole clips by listening time. Never silently backfill an absent category.
export function plan(
  all: Clip[],
  target: number,
  share: number,
  missing = 0,
): Mix {
  const sorted = [...all].sort(
    (a, b) => a.source.localeCompare(b.source) || a.start - b.start,
  );
  // Keep whole cues. A neighbouring line may overlap a saved cue but
  // must never extend it or replay the same audio in both categories.
  const bookmarks = sorted.filter((c) => c.saved);
  let next = 0;
  const union: Clip[] = [];
  for (const c of sorted) {
    if (!c.saved) {
      while (next < bookmarks.length) {
        const b = bookmarks[next];
        const order = b.source.localeCompare(c.source);
        if (order > 0 || (!order && b.end > c.start)) break;
        next++;
      }
      const b = bookmarks[next];
      if (b?.source === c.source && b.start < c.end) continue;
    }
    const last = union.at(-1);
    if (last && last.source === c.source && last.end > c.start) {
      last.end = Math.max(last.end, c.end);
    } else union.push({ ...c });
  }
  const clips: Clip[] = [];
  let total = 0,
    saved = 0;
  for (const type of [true, false]) {
    let remaining = Math.round(target * (type ? share : 1 - share));
    if (!remaining) continue;
    for (const c of union) {
      if (c.saved !== type || lengthMs(c) > remaining || clips.length >= 500)
        continue;
      clips.push(c);
      remaining -= lengthMs(c);
      total += lengthMs(c);
      if (type) saved += lengthMs(c);
    }
  }
  return { clips, total, saved, missing };
}
export function clampCursor(mix: Mix, cursor: Cursor): Cursor {
  const index = Number.isInteger(cursor.index)
    ? Math.max(0, Math.min(cursor.index, mix.clips.length - 1))
    : 0;
  const clip = mix.clips[index];
  const offset =
    clip && Number.isFinite(cursor.offset)
      ? Math.max(0, Math.min(lengthMs(clip) - 1, Math.round(cursor.offset)))
      : 0;
  return { index, offset };
}
export async function openMixSource(
  copy: Copy,
  owner: string,
  signal: AbortSignal,
) {
  checkMix(owner);
  if (copy.ep.playback !== "saved" || signal.aborted)
    throw Error("Unavailable");
  const sidecar = await resolveSidecar(copy.ep);
  if (copy.source !== (await version(copy.ep, sidecar)))
    throw Error("Recording changed.");
  checkMix(owner);
  const result = await resolveAudioUrl(copy.ep, signal);
  try {
    checkMix(owner);
    if (signal.aborted) throw Error("Cancelled");
    return result;
  } catch (e) {
    result.revoke?.();
    throw e;
  }
}
