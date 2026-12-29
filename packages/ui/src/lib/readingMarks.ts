import type {
  ReadingDocument,
  ReadingProgress,
  ReadingRecord,
  ReadingSummary,
} from "./reading";
import type { SettingRow } from "./types";

// Each local copy writes only its own rows. Two offline devices can edit
// different bookmarks without either replacing the other's whole list.
// Keys identify a specific sequence of passages, independent of whether
// this device has downloaded the audio or renamed the show.
type Position = [time: number, sentence: number, audioMs: number, done: number];
type Mark = [sentence: number, signedTime: number];
export interface ReadingMarks {
  prefix: string;
  writer: string;
  clock: number;
  position?: Position;
  // Revision of the last position this copy read or confirmed. Kept local.
  seenPosition?: string;
  // The last observed position clock, separate from bookmark timestamps.
  seenAt?: number;
  basedOn?: number;
  choosing?: Position;
  marks: Mark[];
  dirty: number[];
}

const width = 512; // Worst case is under the 16 KiB setting limit.
const resume = -1;
export function positionRevision(state: ReadingMarks) {
  return state.position && JSON.stringify([state.writer, ...state.position]);
}
const isTime = (x: number) => Number.isSafeInteger(x) && x > 0;
export const capturedReading = (d: ReadingDocument) =>
  !!d.source || d.origin === "device-capture";

export async function newMarks(doc: ReadingDocument): Promise<ReadingMarks> {
  const src = doc.source;
  const identity = src
    ? ["episode", src.episodeKey, src.transcriptHash]
    : ["capture", doc.sentences.map((s) => [s.text, s.startMs, s.endMs])];
  const bytes = new TextEncoder().encode(
    JSON.stringify([...identity, doc.lang, doc.sentences.length]),
  );
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  const hex = (b: Uint8Array) =>
    Array.from(b, (n) => n.toString(16).padStart(2, "0")).join("");
  return {
    prefix: "rd1_" + hex(hash.slice(0, 16)) + "_",
    writer: hex(crypto.getRandomValues(new Uint8Array(8))),
    clock: 0,
    marks: [],
    dirty: [],
  };
}

export function editMarks(
  state: ReadingMarks,
  before: ReadingProgress,
  next: ReadingProgress,
  observedAt: number,
): ReadingMarks {
  const dirty = new Set(state.dirty);
  const when = Math.max(state.clock + 1, Math.floor(observedAt));
  let position = state.position;
  if (
    next.sentence !== before.sentence ||
    next.audioMs !== before.audioMs ||
    next.finished !== before.finished
  ) {
    position = [when, next.sentence, Math.round(next.audioMs), +next.finished];
    dirty.add(resume);
  }
  const old = new Set(before.bookmarks);
  const now = new Set(next.bookmarks);
  const marks = new Map(state.marks);
  for (const i of new Set([...old, ...now])) {
    if (old.has(i) === now.has(i)) continue;
    // Keep removals so a disconnected phone cannot resurrect a bookmark.
    marks.set(i, now.has(i) ? when : -when);
    dirty.add(Math.floor(i / width));
  }
  if (position === state.position && !state.dirty.length && !dirty.size)
    return state;
  return {
    ...state,
    position,
    basedOn: position !== state.position ? (state.seenAt ?? 0) : state.basedOn,
    choosing: undefined,
    clock: when,
    marks: [...marks],
    dirty: [...dirty],
  };
}

// The server splits dots into nested objects and rejects array values.
// Use a flat key and a scalar numeric encoding for each independent row.
// Explicit numeric allowlist. Never serialize a document, a passage,
// an audio file ID, a title, or even a whole ReadingProgress object.
export function markWrites(state: ReadingMarks) {
  // Fail closed if a restored backup contains malformed local state.
  if (
    !/^rd1_[a-f0-9]{32}_$/.test(state.prefix) ||
    !/^[a-f0-9]{16}$/.test(state.writer)
  )
    throw Error("Invalid progress key.");
  return state.dirty.map((part) => {
    if (!Number.isSafeInteger(part) || part < resume || part > 999999)
      throw Error("Invalid bookmark page.");
    const key = state.prefix + state.writer + "_" + (part < 0 ? "p" : part);
    if (part === resume && state.position) {
      const [at, sentence, ms, done] = state.position;
      if (
        !isTime(at) ||
        !Number.isSafeInteger(sentence) ||
        sentence < 0 ||
        !Number.isSafeInteger(ms) ||
        ms < 0 ||
        (done !== 0 && done !== 1)
      )
        throw Error("Invalid position.");
      const base = state.basedOn ?? 0;
      if (!Number.isSafeInteger(base) || base < 0 || base >= at)
        throw Error("Invalid position revision.");
      return { key, value: JSON.stringify([at, sentence, ms, done, base]), at };
    }
    const value = state.marks
      .filter(([i]) => Math.floor(i / width) === part)
      .map(([i, time]) => [i, time]);
    if (
      !value.length ||
      value.length > width ||
      value.some(
        ([i, t]) => !Number.isSafeInteger(i) || !Number.isSafeInteger(t) || !t,
      )
    )
      throw Error("Invalid bookmarks.");
    const at = Math.max(...value.map(([, time]) => Math.abs(time)));
    return { key, value: JSON.stringify(value), at };
  });
}

export function mergeMarks(
  local: ReadingMarks,
  record: ReadingRecord | ReadingSummary,
  rows: Record<string, SettingRow>,
) {
  const length =
    "document" in record
      ? record.document.sentences.length
      : record.sentenceCount;
  const valid = (i: number) => Number.isInteger(i) && i >= 0 && i < length;
  const marks = new Map(local.marks);
  let incoming: Position | undefined;
  let basedOn: number | undefined;
  let writer = "";
  let clock = local.clock;
  for (const [key, row] of Object.entries(rows)) {
    if (!key.startsWith(local.prefix)) continue;
    const suffix = key.slice(local.prefix.length);
    if (!/^[a-f0-9]{16}_(p|\d+)$/.test(suffix)) continue;
    const source = suffix.slice(0, 16);
    if (typeof row?.value !== "string" || row.value.length > 16384) continue;
    let value: unknown;
    try {
      value = JSON.parse(row.value);
    } catch {
      continue;
    }
    if (!Array.isArray(value)) continue;
    if (suffix.endsWith("_p")) {
      const [at, sentence, ms, done] = value;
      if (
        !isTime(at) ||
        !valid(sentence) ||
        !Number.isSafeInteger(ms) ||
        ms < 0 ||
        (done !== 0 && done !== 1)
      )
        continue;
      if (
        !incoming ||
        at > incoming[0] ||
        (at === incoming[0] && source > writer)
      ) {
        incoming = [at, sentence, ms, done];
        const parent = value[4];
        basedOn =
          Number.isSafeInteger(parent) && parent >= 0 && parent < at
            ? parent
            : undefined;
        writer = source;
      }
      clock = Math.max(clock, at);
    } else {
      if (value.length > width) continue;
      const part = Number(suffix.slice(17));
      for (const entry of value) {
        if (!Array.isArray(entry)) continue;
        const [i, stamp] = entry;
        if (
          !valid(i) ||
          Math.floor(i / width) !== part ||
          !Number.isSafeInteger(stamp) ||
          !stamp
        )
          continue;
        const last = marks.get(i) ?? 0;
        if (Math.abs(stamp) > Math.abs(last) || stamp === -Math.abs(last))
          marks.set(i, stamp);
        clock = Math.max(clock, Math.abs(stamp));
      }
    }
  }

  const progress = { ...record.progress };
  const own = local.position;
  const revision = incoming && JSON.stringify([writer, ...incoming]);
  const confirmed = !!(
    local.choosing &&
    revision === positionRevision({ ...local, position: local.choosing })
  );
  // Both devices can read the same revision before either write arrives.
  // The losing writer must keep its copy until the user chooses. Legacy
  // rows without a parent keep the previous behavior for clean readers.
  const concurrent = !!(
    own &&
    incoming &&
    basedOn !== undefined &&
    writer !== local.writer &&
    local.seenPosition === positionRevision(local) &&
    basedOn < own[0] &&
    (incoming[0] > own[0] || (incoming[0] === own[0] && writer > local.writer))
  );
  const dirty = !confirmed && (local.dirty.includes(resume) || concurrent);
  const conflict = !!(
    dirty &&
    incoming &&
    own &&
    revision !== local.seenPosition &&
    (own[1] !== incoming[1] || own[2] !== incoming[2] || own[3] !== incoming[3])
  );
  const position =
    (!local.dirty.includes(resume) || confirmed) &&
    !conflict &&
    incoming &&
    (!own ||
      incoming[0] > own[0] ||
      (incoming[0] === own[0] && writer > local.writer))
      ? incoming
      : own;
  if (position) {
    const [at, sentence, ms, done] = position;
    progress.sentence = sentence;
    progress.audioMs = ms;
    progress.finished = !!done;
    progress.startedAtMs ??= at;
    progress.lastReadAtMs = Math.max(at, progress.lastReadAtMs ?? 0);
  }
  const bookmarks = new Set(progress.bookmarks);
  for (const [i, stamp] of marks) {
    if (stamp > 0) bookmarks.add(i);
    else bookmarks.delete(i);
  }
  progress.bookmarks = [...bookmarks].sort((a, b) => a - b);
  const state = { ...local, clock };
  if (confirmed) {
    state.position = incoming;
    state.choosing = undefined;
    state.dirty = [];
  } else if (conflict && !local.dirty.includes(resume)) {
    state.dirty = [...local.dirty, resume];
  }
  if (!conflict && (!local.dirty.includes(resume) || confirmed)) {
    state.seenPosition = revision ?? local.seenPosition ?? "";
    state.seenAt = incoming?.[0] ?? local.seenAt ?? 0;
  }
  const remote = incoming && {
    ...progress,
    sentence: incoming[1],
    audioMs: incoming[2],
    finished: !!incoming[3],
    lastReadAtMs: incoming[0],
  };
  return { state, progress, conflict, remote, revision, confirmed };
}
