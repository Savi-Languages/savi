import { readingDigest, readingEpisodeKey } from "./episodeReading";
import type { LibraryEpisode } from "./driveLibrary";
import { isSpokenCaption } from "./captionDialogue";
import { matchesLanguage } from "./languageTag";
import { api } from "./instances";
import { evidenceReader, learnerKey } from "./localEvidence";
import { passageWords } from "./vocabularyEvidence";
import { estimateWord } from "./wordKnowledge";
import type { Sidecar } from "./types";

export type Mode = "listening" | "reading";
type Sample = { cue: number; listening: number | null; reading: number | null };
type Mark = {
  slot: number;
  at: number;
  anchor: number;
  samples: Sample[];
  result: boolean | null;
};
export type Snapshot = { marks: Mark[]; synced: boolean };

export function estimateCue(
  text: string,
  mode: Mode,
  now: number,
  lang: string,
) {
  if (!matchesLanguage(lang, "ja")) return null;
  const evidence = evidenceReader();
  const scores = passageWords(text).map((word) => {
    const facts = evidence(word);
    const e = facts?.[mode];
    if (!e || !(e.hit + e.miss > 0 || e.hint)) return null;
    return estimateWord({ word, now, evidence: facts }, mode).probability;
  });
  // A changed set of measured words cannot support a comparison.
  if (!scores.length || scores.some((s) => s === null)) return null;
  return Math.round(
    (10000 * scores.reduce<number>((s, x) => s + (x ?? 0), 0)) / scores.length,
  );
}

export function firstView(
  s: Sidecar,
  seen: boolean,
  now: number,
  lang = s.lang,
): Mark {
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
    const value = (mode: Mode) =>
      seen ? null : estimateCue(s.lines[cue].text, mode, now, lang);
    return { cue, reading: value("reading"), listening: value("listening") };
  });
  return { slot: 0, at: now, anchor: now, samples, result: null };
}

function baselineId(base: Mark) {
  return JSON.stringify([base.anchor, base.samples.map((s) => s.cue)]);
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
  return readingDigest([
    "episodeRecall1",
    readingEpisodeKey(ep),
    ep.lang ?? s.lang,
    s.lines.map((l) => [l.index, l.startMs, l.endMs, l.text]),
  ]);
}

const syncing = new Map<string, Promise<Snapshot>>();
const estimateInRange = (n: number | null) =>
  n === null || (Number.isInteger(n) && n >= 0 && n <= 10000);

// Keep an offline, append-only copy until the server returns its winners.
// The server accepts no text or paths. Reconcile baseline before answers.
export function recallSession(
  owner: string,
  key: string,
  first: Mark,
  size: number,
) {
  const cache = JSON.stringify(["soak.recall.1", owner, key]);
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
  function read() {
    guard();
    const raw = localStorage.getItem(cache);
    if (raw) return valid(JSON.parse(raw));
    const marks = valid([first]);
    localStorage.setItem(cache, JSON.stringify(marks));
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
  return { read, append, sync, owner, key };
}
export type RecallSession = ReturnType<typeof recallSession>;

export async function startRecall(
  ep: LibraryEpisode,
  s: Sidecar,
  seen: boolean,
) {
  const owner = learnerKey();
  if (!owner || !s.lines.length) return;
  const base = firstView(s, seen, Date.now(), ep.lang ?? s.lang);
  if (!base.samples.length) return;
  const session = recallSession(
    owner,
    await recallKey(ep, s),
    base,
    s.lines.length,
  );
  session.read();
  return session;
}
