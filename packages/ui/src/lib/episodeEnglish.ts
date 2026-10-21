import { resolveSidecar } from "./audioSource";
import { subtitleTrack } from "./episodeReadingLibrary";
import { parseEpisodeSubtitles } from "./episodeReading";
import type { LibraryEpisode } from "./driveLibrary";
import type { EnglishSubtitles, SourceSubtitleCue } from "./types";
import { assertTodayScope } from "./todayReviewClient";

const normalized = (text: string) => text.replace(/\s+/g, " ").trim();
const overlap = (a: SourceSubtitleCue, b: SourceSubtitleCue) =>
  Math.max(0, Math.min(a.endMs, b.endMs) - Math.max(a.startMs, b.startMs));
function validCues(value: unknown): value is SourceSubtitleCue[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.length <= 20000 &&
    value.every(
      (c, i) =>
        c &&
        Number.isSafeInteger(c.startMs) &&
        Number.isSafeInteger(c.endMs) &&
        c.startMs >= 0 &&
        c.endMs > c.startMs &&
        c.endMs <= 604800000 &&
        typeof c.text === "string" &&
        c.text.trim() &&
        c.text.length <= 10000 &&
        (!i || value[i - 1].startMs <= c.startMs),
    )
  );
}
export function validEnglishTrack(value: unknown, captureId: string | undefined): value is EnglishSubtitles {
  const v = value as EnglishSubtitles | undefined;
  return (
    !!v &&
    v.version === 1 &&
    /^en(?:-[a-zA-Z]+)*$/.test(v.language) &&
    ["netflix", "youtube"].includes(v.provider) &&
    typeof v.sourceId === "string" &&
    v.sourceId.startsWith(v.provider + ":") &&
    v.sourceId.replace(/[^A-Za-z0-9._-]+/g, "_") === captureId &&
    typeof v.trackId === "string" &&
    !!v.trackId &&
    v.trackId.length <= 256 &&
    !v.trackId.includes("://") &&
    Number.isSafeInteger(v.sourceOffsetMs ?? 0) &&
    Math.abs(v.sourceOffsetMs ?? 0) <= 86400000 &&
    validCues(v.sourceCues) &&
    validCues(v.cues)
  );
}
/** Conservative temporal alignment, after confirming the exact original cue.
 * A substantial overlap is required; tiny timing edges are not translations. */
export function alignedEnglish(track: EnglishSubtitles, target: SourceSubtitleCue): string | undefined {
  const source = track.sourceCues.filter(
    (c) => c.startMs === target.startMs && c.endMs === target.endMs && normalized(c.text) === normalized(target.text),
  );
  if (source.length !== 1 || track.sourceCues.some((c) => c !== source[0] && overlap(c, target) > 100)) return;
  // Primary may have a user display offset; English stays in raw platform time.
  target = {
    ...target,
    startMs: target.startMs - (track.sourceOffsetMs ?? 0),
    endMs: target.endMs - (track.sourceOffsetMs ?? 0),
  };
  const matches = track.cues.filter(
    (c) => overlap(c, target) >= Math.min(c.endMs - c.startMs, target.endMs - target.startMs) * 0.35,
  );
  if (!matches.length) return;
  // Require meaningful coverage of the target, not just a neighboring cue.
  let end = target.startMs,
    covered = 0;
  for (const c of matches) {
    const start = Math.max(target.startMs, c.startMs, end),
      stop = Math.min(target.endMs, c.endMs);
    if (stop > start) covered += stop - start;
    end = Math.max(end, stop);
  }
  if (covered < (target.endMs - target.startMs) * 0.5) return;
  return matches.map((c) => c.text).join(" ");
}
export function surroundingDialogue(cues: SourceSubtitleCue[], target: SourceSubtitleCue): string {
  const index = cues.findIndex((c) => c.startMs === target.startMs && normalized(c.text) === normalized(target.text));
  if (index < 0) return "";
  const nearby = (rows: SourceSubtitleCue[]) =>
    rows
      .filter((c) => c.startMs <= target.endMs + 15000 && c.endMs >= target.startMs - 15000)
      .map((c) => c.text)
      .join("\n");
  const before = nearby(cues.slice(Math.max(0, index - 3), index)),
    after = nearby(cues.slice(index + 1, index + 4));
  return [before && `Before:\n${before}`, after && `After:\n${after}`].filter(Boolean).join("\n").slice(0, 6000);
}
export interface EpisodeEnglishSource {
  cues: SourceSubtitleCue[];
  english?: EnglishSubtitles;
  scope: "full" | "captured";
}
const sources = new Map<string, { at: number; task: Promise<EpisodeEnglishSource> }>();
export async function loadEpisodeEnglishSource(
  scope: string,
  episode: LibraryEpisode,
  refresh = false,
): Promise<EpisodeEnglishSource> {
  assertTodayScope(scope);
  const key = JSON.stringify([scope, episode.source, episode.id, episode.createdAtMs, episode.drive?.sidecarRevision]);
  const cached = sources.get(key);
  let task = !refresh && cached && Date.now() - cached.at < 30000 ? cached.task : undefined;
  if (!task) {
    task = (async () => {
      const sidecar = await resolveSidecar(episode);
      assertTodayScope(scope);
      const english = validEnglishTrack(sidecar.englishSubtitles, episode.captureId ?? undefined)
        ? sidecar.englishSubtitles
        : undefined;
      if (english) return { cues: english.sourceCues, english, scope: "full" as const };
      const raw = await subtitleTrack(episode);
      assertTodayScope(scope);
      if (raw) {
        try {
          return { cues: parseEpisodeSubtitles(raw), scope: "full" as const };
        } catch {
          /* Saved dialogue is still useful. */
        }
      }
      return {
        cues: sidecar.lines.map((l) => ({
          text: l.text,
          startMs: l.sourceStartMs,
          endMs: l.sourceStartMs + Math.max(1, l.endMs - l.startMs),
        })),
        scope: "captured" as const,
      };
    })().catch((error) => {
      sources.delete(key);
      throw error;
    });
    sources.set(key, { at: Date.now(), task });
    while (sources.size > 12) sources.delete(sources.keys().next().value!);
  }
  const source = await task;
  assertTodayScope(scope);
  return source;
}
export function sourceCue(
  source: EpisodeEnglishSource,
  sentence: string,
  startMs?: number,
): SourceSubtitleCue | undefined {
  const matches = source.cues.filter(
    (c) => (startMs === undefined || c.startMs === startMs) && normalized(c.text) === normalized(sentence),
  );
  return matches.length === 1 ? matches[0] : undefined;
}
