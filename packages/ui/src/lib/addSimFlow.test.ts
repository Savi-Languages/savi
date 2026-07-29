import { describe, expect, it } from "vitest";
import {
  doneCount,
  initialRun,
  nextPending,
  payloads,
  runReducer,
  type RunState,
} from "./addSimFlow";
import type { EpisodeSubtitlesPayload } from "./types";

function payload(episode: number): EpisodeSubtitlesPayload {
  return {
    episodeNumber: episode,
    lemmaCounts: [{ lemma: "casa", count: 1 }],
    tokenCount: 100,
    speakingMs: 60_000,
    cueCount: 50,
    subtitleFileName: `ep${episode}.srt`,
  };
}

function run(...events: Parameters<typeof runReducer>[1][]): RunState {
  return events.reduce(runReducer, initialRun([1, 2, 3]));
}

describe("the staged-fetch run state", () => {
  it("starts all-pending, first episode next", () => {
    const state = initialRun([1, 2, 3]);
    expect(nextPending(state)).toBe(1);
    expect(doneCount(state)).toBe(0);
    expect(payloads(state)).toBeNull();
  });

  it("advances past fetched episodes and records ETA samples", () => {
    const state = run(
      { type: "fetching", episode: 1 },
      { type: "fetched", episode: 1, payload: payload(1), elapsedMs: 1200 },
    );
    expect(nextPending(state)).toBe(2);
    expect(doneCount(state)).toBe(1);
    expect(state.sampleMs).toEqual([1200]);
  });

  it("a 404 flips the episode to needs-upload and the run continues past it", () => {
    const state = run({ type: "fetching", episode: 1 }, { type: "notFound", episode: 1 });
    expect(state.episodes[1]).toEqual({ status: "needsUpload" });
    expect(nextPending(state)).toBe(2);
  });

  it("an upload resolves a needs-upload episode without polluting the ETA", () => {
    const state = run(
      { type: "notFound", episode: 1 },
      { type: "uploaded", episode: 1, payload: payload(1) },
    );
    expect(state.episodes[1]).toEqual({ status: "done", payload: payload(1) });
    expect(state.sampleMs).toEqual([]);
  });

  it("a failure is retryable", () => {
    let state = run(
      { type: "fetching", episode: 1 },
      { type: "failed", episode: 1, message: "OpenSubtitles: HTTP 503" },
    );
    // Errors wait for a manual retry; the run continues past them.
    expect(state.episodes[1]).toEqual({ status: "error", message: "OpenSubtitles: HTTP 503" });
    expect(nextPending(state)).toBe(2);
    state = runReducer(state, { type: "retry", episode: 1 });
    expect(nextPending(state)).toBe(1);
  });

  it("a missing key halts the whole run and rolls the in-flight episode back", () => {
    const state = run({ type: "fetching", episode: 1 }, { type: "noKey" });
    expect(state.halt).toEqual({ kind: "noKey" });
    expect(state.episodes[1]).toEqual({ status: "pending" });
    expect(nextPending(state)).toBeNull();
  });

  it("quota exhaustion halts with the server's message, and resume continues", () => {
    let state = run(
      { type: "fetching", episode: 1 },
      { type: "fetched", episode: 1, payload: payload(1), elapsedMs: 900 },
      { type: "fetching", episode: 2 },
      { type: "quota", message: "resets at UTC midnight" },
    );
    expect(state.halt).toEqual({ kind: "quota", message: "resets at UTC midnight" });
    expect(nextPending(state)).toBeNull();
    state = runReducer(state, { type: "resume" });
    expect(state.halt).toBeNull();
    // The rolled-back episode goes again; completed work survives the halt.
    expect(nextPending(state)).toBe(2);
    expect(doneCount(state)).toBe(1);
  });

  it("payloads assemble in season order once everything is done", () => {
    const state = run(
      { type: "fetched", episode: 2, payload: payload(2), elapsedMs: 1 },
      { type: "notFound", episode: 3 },
      { type: "fetched", episode: 1, payload: payload(1), elapsedMs: 1 },
      { type: "uploaded", episode: 3, payload: payload(3) },
    );
    expect(payloads(state)?.map((p) => p.episodeNumber)).toEqual([1, 2, 3]);
  });
});
