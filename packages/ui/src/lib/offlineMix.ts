import { episodeAssetKey } from "./useEpisodeAudio";
import { resolveSidecar, resolveAudioUrl } from "./audioSource";
import type { LibraryEpisode } from "./driveLibrary";
import { episodeSidecarDigest, readingDigest } from "./episodeReading";
import { isSpokenCaption } from "./captionDialogue";
import type { Sidecar } from "./types";
import type { WatchReviewItem } from "./watchReview";
import { matchesLanguage, transcriptLanguage } from "./languageTag";
import { readingAccountScope } from "./readingRepository";

export type Clip = {
  source: string;
  start: number;
  end: number;
  saved: boolean;
};
export const mixMinutes = ["1", "5", "10", "15"] as const;
export const mixFocus = ["recent", "difficult", "familiar"] as const;
export type Focus = (typeof mixFocus)[number];
export type MixRequest = {
  minutes: (typeof mixMinutes)[number];
  share: "0" | "0.5" | "1";
  // Keep listening-check preferences local. Transfer only the selected cuts.
  focus?: Focus;
};
export type Mix = {
  clips: Clip[];
  total: number;
  saved: number;
  missing: number;
  request?: MixRequest;
};
export type Cursor = { index: number; offset: number };
export type SavedMix = { mix: Mix; position: Cursor };
export const maxClips = 500;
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
      if (!matchesLanguage(transcriptLanguage(sidecar.lang, ep.lang), lang))
        continue;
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
  include?: (copy: Copy, cue: number) => boolean,
) {
  const all: Clip[] = [];
  const eligible = bookmarks.filter(
    (b) => b.bookmarked !== false && matchesLanguage(b.lang, lang),
  );
  const matches = new Map<WatchReviewItem, Clip | null>();
  const stamp = (ms: number, text: string) => JSON.stringify([ms, text]);
  const direct = new Map<string, Set<Copy>>();
  const captures = new Map<string, Copy | null>();
  for (const copy of downloads) {
    const { id, captureId } = copy.ep;
    for (const key of [id, captureId]) {
      if (!key) continue;
      const group = direct.get(key) ?? new Set<Copy>();
      group.add(copy);
      direct.set(key, group);
    }
    if (captureId)
      captures.set(captureId, captures.has(captureId) ? null : copy);
  }
  const byRecording = new Map<Copy, Map<string, WatchReviewItem[]>>();
  for (const b of eligible) {
    if (b.textTiming === "untimed" || !Number.isSafeInteger(b.lineStartMs))
      continue;
    const exact = direct.get(b.episodeId);
    const alias = captures.get(b.episodeId.replace(/[^a-zA-Z0-9._-]+/g, "_"));
    const key = stamp(b.lineStartMs, b.lineText);
    for (const copy of exact ?? (alias ? [alias] : [])) {
      const lines =
        byRecording.get(copy) ?? new Map<string, WatchReviewItem[]>();
      const group = lines.get(key) ?? [];
      group.push(b);
      lines.set(key, group);
      byRecording.set(copy, lines);
    }
  }
  for (const copy of downloads) {
    const { sidecar, source } = copy;
    const saved = byRecording.get(copy);
    for (const [cue, line] of sidecar.lines.entries()) {
      const { startMs: start, endMs: end } = line;
      if (
        !Number.isSafeInteger(start) ||
        !Number.isSafeInteger(end) ||
        start < 0 ||
        end <= start ||
        !isSpokenCaption(line.text, lang)
      )
        continue;
      const clip = { source, start, end, saved: false };
      // Resolve saved-line identity against the whole library, even when a
      // focus would otherwise hide one of several matching recordings.
      if (!include || include(copy, cue)) all.push(clip);
      if (!saved) continue;
      const key = stamp(line.sourceStartMs, line.text);
      for (const item of saved.get(key) ?? []) {
        // A second match, even on another download, is ambiguous.
        matches.set(item, matches.has(item) ? null : clip);
      }
    }
  }
  let missing = 0;
  for (const item of eligible) {
    const clip = matches.get(item);
    if (clip) clip.saved = true;
    else missing++;
  }
  return { all, missing };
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
      if (
        c.saved !== type ||
        lengthMs(c) > remaining ||
        clips.length >= maxClips
      )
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
export function restoreMix(raw: string | null): SavedMix | undefined {
  if (!raw) return;
  try {
    const { mix, position } = JSON.parse(raw) as SavedMix;
    if (
      !Array.isArray(mix.clips) ||
      !mix.clips.length ||
      mix.clips.length > maxClips ||
      !Number.isSafeInteger(mix.missing) ||
      mix.missing < 0
    )
      return;
    let total = 0;
    let saved = 0;
    for (const clip of mix.clips) {
      if (
        !clip ||
        typeof clip.source !== "string" ||
        !clip.source ||
        typeof clip.saved !== "boolean" ||
        !Number.isSafeInteger(clip.start) ||
        !Number.isSafeInteger(clip.end) ||
        clip.start < 0 ||
        clip.end <= clip.start
      )
        return;
      total += lengthMs(clip);
      if (clip.saved) saved += lengthMs(clip);
    }
    if (total !== mix.total || saved !== mix.saved || total > 15 * 60000)
      return;
    // A legacy mix can resume without a target. Never infer its original
    // request from the current settings or from the amount that fit.
    const request = mix.request;
    const target = Number(request?.minutes) * 60000;
    const quota = Number(request?.share) * target;
    if (
      !request ||
      !mixMinutes.includes(request.minutes) ||
      !["0", "0.5", "1"].includes(request.share) ||
      saved > quota ||
      total - saved > target - quota
    )
      delete mix.request;
    else if (request.focus !== undefined && !mixFocus.includes(request.focus))
      delete request.focus;
    return { mix, position: clampCursor(mix, position) };
  } catch {
    return undefined;
  }
}

export async function verifyMixSource(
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
  if (signal.aborted) throw Error("Cancelled");
  return sidecar;
}

export async function openMixSource(
  copy: Copy,
  owner: string,
  signal: AbortSignal,
) {
  await verifyMixSource(copy, owner, signal);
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
