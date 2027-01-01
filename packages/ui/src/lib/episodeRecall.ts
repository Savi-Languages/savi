import { readingDigest, readingEpisodeKey } from "./episodeReading";
import { hasAudioTiming, type ReadingDocument } from "./reading";
import type { LibraryEpisode } from "./driveLibrary";
import { isSpokenCaption } from "./captionDialogue";
import { api } from "./instances";
import { evidenceReader, learnerKey } from "./localEvidence";
import {
  estimateInRange,
  freezeWords,
  measureLine,
  wordBaseline,
  type FirstWords,
  type Measurement,
  type Mode,
} from "./recallEstimates";
import type { Sidecar } from "./types";

type Sample = { cue: number; listening: number | null; reading: number | null };
type Mark = {
  slot: number;
  at: number;
  anchor: number;
  samples: Sample[];
  result: boolean | null;
};
export type Snapshot = { marks: Mark[]; synced: boolean };

export function firstView(
  s: Sidecar,
  seen: boolean,
  now: number,
  lang = s.lang,
  capture?: Measurement[],
): Mark {
  const evidence = evidenceReader();
  const choices = s.lines.flatMap((line, i) =>
    line.startMs >= 0 &&
    line.endMs > line.startMs &&
    isSpokenCaption(line.text, lang)
      ? [i]
      : [],
  );
  const count = Math.min(choices.length, 5);
  const samples = Array.from({ length: count }, (_, i) => {
    const cue = choices[Math.floor(((i + 0.5) * choices.length) / count)];
    const line = measureLine(s.lines[cue].text, now, lang, evidence);
    capture?.push(line);
    return {
      cue,
      reading: seen ? null : line.reading,
      listening: seen ? null : line.listening,
    };
  });
  return { slot: 0, at: now, anchor: now, samples, result: null };
}

export function baselineId(base: Mark) {
  return JSON.stringify([
    base.anchor,
    base.samples.map((s) => [s.cue, s.listening, s.reading]),
  ]);
}

export function nextAttempt(marks: Mark[]) {
  const base = marks[0];
  if (!base) return;
  for (const [i, s] of base.samples.entries()) {
    for (const mode of ["listening", "reading"] as const) {
      const slot = 2 * i + (mode === "listening" ? 1 : 2);
      if (!marks.some((m) => m.slot === slot))
        return { ...s, slot, mode, id: baselineId(base) + ":" + slot };
    }
  }
}

export function recallStats(marks: Mark[], mode: Mode) {
  const results = marks.filter(
    (m) =>
      m.slot > 0 &&
      m.slot % 2 === (mode === "listening" ? 1 : 0) &&
      typeof m.result === "boolean",
  );
  return {
    hits: results.filter((m) => m.result).length,
    n: results.length,
    elapsed: results.map((m) => m.at - m.anchor),
  };
}

export function recallKey(ep: LibraryEpisode, s: Sidecar) {
  return transcriptKey(
    readingEpisodeKey(ep),
    ep.lang ?? s.lang,
    s.lines.map((l) => [l.index, l.startMs, l.endMs, l.text]),
  );
}

function transcriptKey(
  episode: string,
  language: Sidecar["lang"],
  lines: [number, number, number, string][],
) {
  return readingDigest(["episodeRecall1", episode, language, lines]);
}

const syncing = new Map<string, Promise<Snapshot>>();

function recallCache(owner: string, key: string, size: number) {
  const cache = JSON.stringify(["soak.recall.1", owner, key]);
  const local = cache + ":words:1";
  const guard = () => {
    if (!owner || owner !== learnerKey()) throw Error("Account changed.");
  };
  const valid = (marks: Mark[]) => {
    const base = marks?.[0];
    if (
      !Array.isArray(marks) ||
      !base ||
      base.slot !== 0 ||
      base.result !== null ||
      base.at <= 0 ||
      !Array.isArray(base.samples) ||
      !base.samples.length ||
      base.samples.length > 5 ||
      marks.length > 1 + base.samples.length * 2 ||
      base.samples.some(
        (s, i) =>
          !Number.isSafeInteger(s?.cue) ||
          s.cue < 0 ||
          s.cue >= size ||
          (i > 0 && base.samples[i - 1].cue >= s.cue) ||
          !estimateInRange(s.reading) ||
          !estimateInRange(s.listening) ||
          Object.keys(s).some(
            (k) => !["cue", "reading", "listening"].includes(k),
          ),
      ) ||
      marks.some(
        (m, i) =>
          m?.slot !== i ||
          m.anchor !== base.at ||
          !Number.isSafeInteger(m.at) ||
          m.at < m.anchor ||
          (m.result !== null && typeof m.result !== "boolean") ||
          !Array.isArray(m.samples) ||
          (i > 0 && m.samples.length !== 0) ||
          Object.keys(m).some(
            (k) => !["slot", "at", "anchor", "samples", "result"].includes(k),
          ),
      )
    )
      throw Error("Check unavailable for this transcript.");
    return marks;
  };
  return { cache, local, guard, valid };
}

// Evidence lookups never create a first view, grade a line or upload results.
function savedMarks(owner: string, key: string, count: number): Mark[] {
  const { cache, guard, valid } = recallCache(owner, key, count);
  guard();
  try {
    const raw = localStorage.getItem(cache);
    return raw ? valid(JSON.parse(raw)) : [];
  } catch {
    return [];
  }
}

// Match the player's exact episode, language, cue sequence, text and timing.
// A subtitle track without the same captured lines cannot supply evidence.
export async function readingRecallAfter(
  owner: string,
  doc: ReadingDocument,
  after: number,
  until = Date.now(),
) {
  if (!doc.source || !Number.isSafeInteger(after) || after >= until) return;
  const lines: [number, number, number, string][] = [];
  for (const line of doc.sentences) {
    const { sourceCue, startMs, endMs } = line;
    if (
      sourceCue &&
      startMs !== undefined &&
      endMs !== undefined &&
      hasAudioTiming(line)
    )
      lines.push([sourceCue.index, startMs, endMs, line.text]);
  }
  if (!lines.length) return;
  const key = await transcriptKey(doc.source.episodeKey, doc.lang, lines);
  const marks = savedMarks(owner, key, lines.length);
  for (const { slot, at, result } of marks) {
    if (slot % 2 === 1 && result !== null && at > after && at <= until)
      return { at, result };
  }
}

// Odd slots are listening, even slots are reading.
export async function listeningChecks(
  owner: string,
  ep: LibraryEpisode,
  s: Sidecar,
) {
  const marks = savedMarks(owner, await recallKey(ep, s), s.lines.length);
  const checks = new Map<number, boolean>();
  for (const mark of marks) {
    if (mark.slot % 2 === 1 && mark.result !== null) {
      const sample = marks[0].samples[(mark.slot - 1) / 2];
      checks.set(sample.cue, mark.result);
    }
  }
  return checks;
}

// Keep an offline, append-only copy until the server returns its winners.
// The server accepts no text or paths. Reconcile baseline before answers.
export function recallSession(
  owner: string,
  key: string,
  first: Mark,
  size: number,
  capture?: FirstWords,
) {
  const { cache, local, guard, valid } = recallCache(owner, key, size);
  function originalWords(base: Mark) {
    guard();
    return wordBaseline(local, baselineId(base), capture);
  }
  function read() {
    guard();
    const raw = localStorage.getItem(cache);
    if (raw) return valid(JSON.parse(raw));
    const marks = valid([first]);
    localStorage.setItem(cache, JSON.stringify(marks));
    // A later open or a sync replacement must never fill in missing scores.
    try {
      if (capture) {
        const baseline = baselineId(first);
        localStorage.setItem(local, JSON.stringify({ baseline, ...capture }));
      } else localStorage.removeItem(local);
    } catch {
      // Keep the synchronized line results if the device is full.
    }
    return marks;
  }
  function append(attemptId: string, result: boolean | null, at = Date.now()) {
    const old = read();
    const next = nextAttempt(old);
    if (!next || attemptId !== next.id)
      throw Error("Check changed. Reopen it.");
    const marks = valid([
      ...old,
      { slot: next.slot, result, at, anchor: old[0].anchor, samples: [] },
    ]);
    localStorage.setItem(cache, JSON.stringify(marks));
    return marks;
  }
  async function upload(): Promise<Snapshot> {
    let sent = 0;
    while (true) {
      const old = read();
      let remote: Mark[];
      try {
        remote = valid(
          await api.postJson<Mark[]>("/v2/episode-recall/" + key, old[sent]),
        );
      } catch {
        return { marks: read(), synced: false };
      }
      const current = read();
      const same = baselineId(remote[0]) === baselineId(current[0]);
      if (
        remote.length <= sent ||
        (sent > 0 && !same) ||
        baselineId(old[0]) !== baselineId(current[0])
      )
        return { marks: current, synced: false };
      const marks = valid(
        same ? [...remote, ...current.slice(remote.length)] : remote,
      );
      localStorage.setItem(cache, JSON.stringify(marks));
      if (!same || remote.length >= marks.length)
        return { marks, synced: remote.length === marks.length };
      sent = remote.length;
    }
  }
  async function sync() {
    guard();
    // Player startup and the open dialog can request the same first view.
    const pending = syncing.get(cache);
    if (pending) return pending;
    const request = upload().finally(() => syncing.delete(cache));
    syncing.set(cache, request);
    return request;
  }
  return { read, append, sync, owner, key, originalWords };
}
export type RecallSession = ReturnType<typeof recallSession>;

export async function startRecall(
  ep: LibraryEpisode,
  s: Sidecar,
  seen: boolean,
) {
  const owner = learnerKey();
  if (!owner || !s.lines.length) return;
  const lines: Measurement[] = [];
  const base = firstView(s, seen, Date.now(), ep.lang ?? s.lang, lines);
  if (!base.samples.length) return;
  const key = await recallKey(ep, s);
  const tokens = lines.map((line) => line.terms.map((t) => t.word));
  const digest = await readingDigest([key, tokens]);
  const session = recallSession(
    owner,
    key,
    base,
    s.lines.length,
    freezeWords(lines, digest, seen),
  );
  session.read();
  return session;
}
