import {
  cleanTitle,
  displayTitle,
  episodeLabel,
  showGroups,
  showOf,
} from "./episodeDisplay";
import type { LibraryEpisode } from "./driveLibrary";
import type {
  ReadingDocument,
  ReadingRecord,
  ReadingSentence,
  ReadingSourceCue,
  ReadingSummary,
} from "./reading";
import { validateReadingDocument } from "./reading";
import { readingSubtitleText } from "./readingSubtitleText";
import type { Sidecar, SidecarLine } from "./types";
export interface SubtitleCue extends ReadingSourceCue {
  text: string;
  furigana?: ReadingSentence["furigana"];
  legacyText?: string;
}
const normalize = (s: string) => s.replace(/\s+/g, " ").trim();
export function matchesCapturedCue(line: SidecarLine, cue: SubtitleCue) {
  if (cue.index !== line.index || cue.startMs !== line.sourceStartMs)
    return false;
  const captured = normalize(line.text);
  return (
    captured === normalize(cue.text) ||
    (cue.legacyText !== undefined && captured === normalize(cue.legacyText))
  );
}

function clock(s: string, tickRate = 1): number {
  const offset = s.match(/^(\d+(?:\.\d+)?)(ms|h|m|s|t)$/);
  const n = offset
    ? Number(offset[1]) *
      { ms: 1, h: 3600000, m: 60000, s: 1000, t: 1000 / tickRate }[offset[2]]!
    : /^\d+(?::\d{2}){1,2}[.,]\d+$/.test(s)
      ? s
          .replace(",", ".")
          .split(":")
          .reduce((n, p) => n * 60 + Number(p), 0) * 1000
      : NaN;
  if (!Number.isFinite(n) || n < 0 || n > 604800000)
    throw Error("Invalid subtitle timestamp.");
  return Math.round(n);
}
/**
 * Same canonical cue ordering as savi-core. Does not infer speech or timing.
 */
export function parseEpisodeSubtitles(raw: string): SubtitleCue[] {
  if (raw.length > 4 * 1024 * 1024) throw Error("Subtitle track exceeds 4 MB.");
  const text = raw.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const cues: Omit<SubtitleCue, "index">[] = [];
  if (/^\s*</.test(text)) {
    if (/<!DOCTYPE|<!ENTITY/i.test(text))
      throw Error("Unsupported subtitle XML declarations.");
    const xml = new DOMParser().parseFromString(text, "application/xml");
    if (xml.getElementsByTagName("parsererror").length)
      throw Error("Invalid subtitle XML.");
    const tt = xml.documentElement;
    const rate = Number(
      tt.getAttribute("ttp:tickRate") ?? tt.getAttribute("tickRate") ?? 1,
    );
    if (!Number.isFinite(rate) || rate <= 0)
      throw Error("Invalid subtitle tick rate.");
    for (const p of Array.from(xml.getElementsByTagNameNS("*", "p"))) {
      const begin = p.getAttribute("begin"),
        end = p.getAttribute("end"),
        dur = p.getAttribute("dur");
      if (!begin || (!end && !dur)) throw Error("Subtitle cue has no timing.");
      const startMs = clock(begin, rate),
        endMs = end ? clock(end, rate) : startMs + clock(dur!, rate);
      for (const br of Array.from(p.getElementsByTagNameNS("*", "br")))
        br.replaceWith(xml.createTextNode(" "));
      const value = normalize(p.textContent ?? "");
      if (value && endMs > startMs) cues.push({ text: value, startMs, endMs });
    }
  } else {
    if (/\[Script Info\]|\[Events\]/i.test(text))
      throw Error("Unsupported subtitle format (ASS/SSA).");
    for (const block of text.split(/\n\s*\n/)) {
      const lines = block.split("\n");
      if (/^(NOTE|STYLE|REGION)(\s|$)/.test(lines[0])) continue;
      const i = lines.findIndex((l) => l.includes("-->"));
      if (i < 0) continue;
      const pair = lines[i].match(/^\s*(\S+)\s+-->\s+(\S+)/);
      if (!pair) throw Error("Invalid subtitle timestamp.");
      const startMs = clock(pair[1]),
        endMs = clock(pair[2]);
      const markup = lines
        .slice(i + 1)
        .join(" ")
        .replace(/\{\\[^}]*\}/g, "");
      const sentence = readingSubtitleText(markup);
      const value = normalize(sentence.text);
      if (!value || endMs <= startMs) continue;
      // Older capture sidecars flattened ruby into the surrounding text.
      // Match that exact historical spelling only at the same cue and time.
      const legacy = normalize(
        markup.replace(/<br\s*\/?\s*>/gi, " ").replace(/<[^>]*>/g, ""),
      );
      cues.push({
        text: value,
        startMs,
        endMs,
        ...(sentence.furigana ? { furigana: sentence.furigana } : {}),
        ...(legacy !== value ? { legacyText: legacy } : {}),
      });
    }
  }
  if (!cues.length) throw Error("Subtitle track contains no readable cues.");
  if (cues.length > 50000) throw Error("Subtitle track exceeds 50,000 cues.");
  return cues
    .sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs)
    .map((c, index) => ({ ...c, index }));
}
export async function readingDigest(value: unknown): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  return Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
    (b) => b.toString(16).padStart(2, "0"),
  ).join("");
}
export function readingEpisodeKey(ep: LibraryEpisode): string {
  return `${ep.captureId ?? `ingest:${ep.id}`}:${ep.lang ?? "und"}`;
}
export function episodeSidecarDigest(s: Sidecar): Promise<string> {
  return readingDigest({ lines: s.lines, spans: s.spans, lang: s.lang });
}

/** Carry study state between two snapshots of the same episode. */
export function episodeRevisionProgress(
  old: ReadingRecord,
  next: ReadingDocument,
) {
  const unchangedSidecar =
    !!old.document.source &&
    old.document.source.sidecarHash === next.source?.sidecarHash;
  const sameAudio =
    unchangedSidecar &&
    !old.progress.audioFileId &&
    !!old.document.source?.audioMd5 &&
    old.document.source.audioMd5 === next.source?.audioMd5;
  const byText = new Map<string, number>();
  const byTime = new Map<string, number>();
  const textKey = (s: ReadingSentence) =>
    JSON.stringify([s.sourceCue?.startMs, s.text]);
  const timeKey = (cue: ReadingSourceCue) => cue.startMs + "/" + cue.endMs;
  const unique = (map: Map<string, number>, key: string, i: number) =>
    map.set(key, map.has(key) ? -1 : i);
  next.sentences.forEach((s, i) => {
    unique(byText, textKey(s), i);
    if (s.sourceCue) unique(byTime, timeKey(s.sourceCue), i);
  });
  const locate = (previous: number) => {
    const s = old.document.sentences[previous];
    if (!s) return -1;
    const exact = byText.get(textKey(s));
    if (exact !== undefined && exact >= 0) return exact;
    // The same captured moment can acquire corrected subtitle spelling.
    return unchangedSidecar && s.sourceCue
      ? (byTime.get(timeKey(s.sourceCue)) ?? -1)
      : -1;
  };
  const current = locate(old.progress.sentence);
  const bookmarks = old.progress.bookmarks.map(locate).filter((i) => i >= 0);
  let audioMs = 0;
  if (current >= 0 && old.progress.audioMs > 0)
    audioMs = sameAudio
      ? old.progress.audioMs
      : (next.sentences[current].startMs ?? 0);
  return {
    ...old.progress,
    sentence: Math.max(0, current),
    bookmarks: [...new Set(bookmarks)].sort((a, b) => a - b),
    audioFileId: null,
    audioMs,
  };
}
export async function buildEpisodeReading(
  ep: LibraryEpisode,
  s: Sidecar,
  raw: string | null,
  audioMd5: string | null,
): Promise<ReadingDocument> {
  const cues: SubtitleCue[] =
    raw !== null
      ? parseEpisodeSubtitles(raw)
      : s.lines.map((l) => ({
          index: l.index,
          text: l.text,
          startMs: l.sourceStartMs,
          endMs: l.sourceStartMs + l.endMs - l.startMs,
        }));
  const byIndex = new Map(s.lines.map((l) => [l.index, l]));
  let last = -1;
  const sentences: ReadingSentence[] = cues.map((c) => {
    const line = byIndex.get(c.index);
    const matches =
      line &&
      matchesCapturedCue(line, c) &&
      Number.isSafeInteger(line.startMs) &&
      Number.isSafeInteger(line.endMs) &&
      line.startMs >= last &&
      line.startMs >= 0 &&
      line.endMs > line.startMs;
    if (matches) last = line.startMs;
    return {
      text: c.text,
      ...(c.furigana ? { furigana: c.furigana } : {}),
      sourceCue: { index: c.index, startMs: c.startMs, endMs: c.endMs },
      ...(matches ? { startMs: line.startMs, endMs: line.endMs } : {}),
    };
  });
  const timed = sentences.filter((s) => s.startMs !== undefined).length;
  const body: Omit<ReadingDocument, "id"> = {
    title: displayTitle(ep),
    author: showOf(ep) ?? "Your shows",
    lang: ep.lang ?? s.lang ?? "und",
    sentences,
    source: {
      kind: "episode",
      episodeKey: readingEpisodeKey(ep),
      episodeId: ep.id,
      captureId: ep.captureId ?? null,
      showKey: showGroups([ep]).keyFor(ep) ?? `episode:${ep.id}`,
      showTitle: showOf(ep) ?? displayTitle(ep),
      transcriptHash: await readingDigest(
        cues.map(({ legacyText: _legacy, ...cue }) => cue),
      ),
      sidecarHash: await episodeSidecarDigest(s),
      audioMd5,
      adapterVersion: 1,
      transcriptScope: raw === null ? "captured-only" : "raw-track",
      audioCoverage:
        audioMd5 === null || timed === 0
          ? "none"
          : timed === sentences.length
            ? "complete"
            : "partial",
    },
  };
  // All immutable fields participate; retries/another device cannot send
  // different content under one ID. Revisions are grouped by episodeKey in the
  // library.
  const hash = await readingDigest(body);
  const id =
    `${hash.slice(0, 8)}-${hash.slice(8, 12)}-5${hash.slice(13, 16)}-` +
    `a${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
  return validateReadingDocument({ id, ...body });
}
function number(ep: LibraryEpisode): [number, number] | null {
  const m = cleanTitle(ep.title).match(/\bS(\d{1,3})E(\d{1,4})\b/i);
  return m ? [Number(m[1]), Number(m[2])] : null;
}
export function orderedReadingEpisodes(
  episodes: LibraryEpisode[],
): LibraryEpisode[] {
  return [...episodes].sort((a, b) => {
    const am = number(a),
      bm = number(b);
    if (am && bm)
      return (
        am[0] - bm[0] ||
        am[1] - bm[1] ||
        readingEpisodeKey(a).localeCompare(readingEpisodeKey(b))
      );
    if (am) return -1;
    if (bm) return 1;
    return (
      (a.createdAtMs ?? Infinity) - (b.createdAtMs ?? Infinity) ||
      a.id.localeCompare(b.id)
    );
  });
}
export function nextReadingEpisode(
  episodes: LibraryEpisode[],
  key: string,
  showKey: string,
  lang: string,
): { episode: LibraryEpisode; label: string } | null {
  const groups = showGroups(episodes);
  const currentEpisode = episodes.find((e) => readingEpisodeKey(e) === key);
  const currentShowKey = currentEpisode
    ? (groups.keyFor(currentEpisode) ?? `episode:${currentEpisode.id}`)
    : showKey;
  const ordered = orderedReadingEpisodes(
    episodes.filter(
      (e) =>
        (e.lang === lang || e.lang === null) &&
        (groups.keyFor(e) ?? `episode:${e.id}`) === currentShowKey,
    ),
  );
  const i = ordered.findIndex((e) => readingEpisodeKey(e) === key);
  if (i < 0 || i + 1 >= ordered.length) return null;
  const current = number(ordered[i]),
    next = ordered[i + 1],
    n = number(next);
  const immediate =
    current &&
    n &&
    ((n[0] === current[0] && n[1] === current[1] + 1) ||
      (n[0] === current[0] + 1 && n[1] === 1));
  return {
    episode: next,
    label:
      `${immediate ? "Next episode" : "Next available"}: ` +
      `${episodeLabel(next)}`,
  };
}
export function readingTitleKey(book: ReadingSummary) {
  return book.source ? "episode:" + book.source.episodeKey : book.id;
}

export function latestEpisodeReadings(
  books: ReadingSummary[],
): ReadingSummary[] {
  const seen = new Set<string>();
  return [...books]
    .sort(
      (a, b) =>
        (b.progress.lastReadAtMs ?? b.updatedAtMs) -
          (a.progress.lastReadAtMs ?? a.updatedAtMs) ||
        b.updatedAtMs - a.updatedAtMs,
    )
    .filter((b) => {
      const key = readingTitleKey(b);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}
