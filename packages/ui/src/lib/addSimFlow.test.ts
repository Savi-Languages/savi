import { describe, expect, it } from "vitest";
import {
  cachedUploadEpisodes,
  doneCount,
  initialRun,
  nextPending,
  payloads,
  runReducer,
  type RunState,
} from "./addSimFlow";
import type { EpisodeSubtitlesPayload } from "./types";
import { fault as makeFault } from "./saviError";

/** One stand-in failure. The flow only carries it; it never reads it, which
 *  is why a single instance serves every case. */
const boom = makeFault({
  component: "test",
  code: "http_error",
  expected: true,
});

function payload(
  episode: number,
  source?: EpisodeSubtitlesPayload["source"],
): EpisodeSubtitlesPayload {
  return {
    episodeNumber: episode,
    lemmaCounts: [{ lemma: "casa", count: 1 }],
    tokenCount: 100,
    speakingMs: 60_000,
    cueCount: 50,
    subtitleFileName: `ep${episode}.srt`,
    ...(source !== undefined ? { source } : {}),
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

  it(
    "a 404 flips the episode to needs-upload " +
      "and the run continues past it",
    () => {
      const state = run(
        { type: "fetching", episode: 1 },
        { type: "notFound", episode: 1 },
      );
      expect(state.episodes[1]).toEqual({ status: "needsUpload" });
      expect(nextPending(state)).toBe(2);
    },
  );

  it(
    "an upload resolves a needs-upload " + "episode without polluting the ETA",
    () => {
      const state = run(
        { type: "notFound", episode: 1 },
        { type: "uploaded", episode: 1, payload: payload(1) },
      );
      expect(state.episodes[1]).toEqual({
        status: "done",
        payload: payload(1),
      });
      expect(state.sampleMs).toEqual([]);
    },
  );

  // Cached uploads (v0.37.0) answer episode-subtitles BEFORE OpenSubtitles,
  // so a wrong file resolves as `done` and the 404-gated upload control never
  // appears. These episodes are the ones the run must offer to replace —
  // without this the mistake is unfixable from inside the app.
  it("names the episodes served from a cached upload", () => {
    const state = run(
      {
        type: "fetched",
        episode: 1,
        payload: payload(1, "opensubtitles"),
        elapsedMs: 900,
      },
      {
        type: "fetched",
        episode: 2,
        payload: payload(2, "upload"),
        elapsedMs: 5,
      },
      { type: "notFound", episode: 3 },
      { type: "uploaded", episode: 3, payload: payload(3, "upload") },
    );
    // Episode 2 came back from the cache; episode 3 is this run's own upload,
    // which is equally replaceable and equally invisible to the 404 path.
    expect(cachedUploadEpisodes(state)).toEqual([2, 3]);
  });

  it("names none when every episode came from the provider", () => {
    const state = run(
      {
        type: "fetched",
        episode: 1,
        payload: payload(1, "opensubtitles"),
        elapsedMs: 1,
      },
      // A payload from a pre-0.37 cloud carries no source at all.
      { type: "fetched", episode: 2, payload: payload(2), elapsedMs: 1 },
    );
    expect(cachedUploadEpisodes(state)).toEqual([]);
  });

  it("a failure is retryable", () => {
    let state = run(
      { type: "fetching", episode: 1 },
      { type: "failed", episode: 1, fault: boom },
    );
    // Errors wait for a manual retry; the run continues past them.
    expect(state.episodes[1]).toEqual({ status: "error", fault: boom });
    expect(nextPending(state)).toBe(2);
    state = runReducer(state, { type: "retry", episode: 1 });
    expect(nextPending(state)).toBe(1);
  });

  it(
    "a missing key halts the whole run " +
      "and rolls the in-flight episode back",
    () => {
      const state = run({ type: "fetching", episode: 1 }, { type: "noKey" });
      expect(state.halt).toEqual({ kind: "noKey" });
      expect(state.episodes[1]).toEqual({ status: "pending" });
      expect(nextPending(state)).toBeNull();
    },
  );

  it(
    "quota exhaustion halts with the server's message, " +
      "and resume continues",
    () => {
      let state = run(
        { type: "fetching", episode: 1 },
        { type: "fetched", episode: 1, payload: payload(1), elapsedMs: 900 },
        { type: "fetching", episode: 2 },
        { type: "quota", fault: boom },
      );
      expect(state.halt).toEqual({ kind: "quota", fault: boom });
      expect(nextPending(state)).toBeNull();
      state = runReducer(state, { type: "resume" });
      expect(state.halt).toBeNull();
      // The rolled-back episode goes again; completed work survives the halt.
      expect(nextPending(state)).toBe(2);
      expect(doneCount(state)).toBe(1);
    },
  );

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

it("keeps a local upload in progress when the provider hits quota", () => {
  const reading = runReducer(initialRun([1, 2]), {
    type: "uploading",
    episode: 1,
  });
  expect(nextPending(reading)).toBe(2);
  const halted = runReducer(reading, { type: "quota", fault: boom });
  expect(halted.episodes[1].status).toBe("uploading");
  expect(payloads(halted)).toBeNull();
});
