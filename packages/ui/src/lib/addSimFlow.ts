// The staged-fetch run state of the add-simulation flow (SV-30), as a pure
// reducer: one episode-subtitles request per episode, each completed one a
// unit of REAL progress, with the flow-level halts (no key, quota) and the
// per-episode fallbacks (404 → upload, error → retry) the endpoint's status
// vocabulary defines. Pure so the transitions are unit-testable without a
// network or a component tree.
import type { SaviError } from "./saviError";

import type { EpisodeSubtitlesPayload } from "./types";

export type EpisodeFetchState =
  | { status: "pending" }
  | { status: "fetching" }
  | { status: "uploading" }
  | { status: "done"; payload: EpisodeSubtitlesPayload }
  /** 404 — OpenSubtitles has nothing; the row offers a file upload. */
  | { status: "needsUpload" }
  /** Anything retryable (502 etc.); waits for a manual retry. */
  | { status: "error"; fault: SaviError };

export type Halt =
  /** 412 — no OpenSubtitles key stored; the flow points at Settings. */
  | { kind: "noKey" }
  /** 429 — every key quota-exhausted; resumable after adding a key. */
  | { kind: "quota"; fault: SaviError }
  | null;

export interface RunState {
  /**
   * Episode numbers in season order — the fetch order and the assembly order.
   */
  order: readonly number[];
  episodes: Record<number, EpisodeFetchState>;
  halt: Halt;
  /** Per-fetch wall times, the ETA's rolling-mean input (uploads excluded —
   *  they say nothing about how long a fetch takes). */
  sampleMs: readonly number[];
}

export type RunEvent =
  | { type: "uploading"; episode: number }
  | { type: "fetching"; episode: number }
  | {
      type: "fetched";
      episode: number;
      payload: EpisodeSubtitlesPayload;
      elapsedMs: number;
    }
  | { type: "notFound"; episode: number }
  | { type: "failed"; episode: number; fault: SaviError }
  | { type: "uploaded"; episode: number; payload: EpisodeSubtitlesPayload }
  | { type: "retry"; episode: number }
  | { type: "noKey" }
  | { type: "quota"; fault: SaviError }
  /** Halt cleared (a key was added); pending episodes go again. */
  | { type: "resume" };

export function initialRun(episodeNumbers: readonly number[]): RunState {
  const episodes: Record<number, EpisodeFetchState> = {};
  for (const n of episodeNumbers) episodes[n] = { status: "pending" };
  return { order: [...episodeNumbers], episodes, halt: null, sampleMs: [] };
}

function withEpisode(
  state: RunState,
  episode: number,
  next: EpisodeFetchState,
): RunState {
  return { ...state, episodes: { ...state.episodes, [episode]: next } };
}

/** A halt rolls any in-flight fetch back to pending — its request died with
 *  the halting response, and it must go again after a resume. */
function rollBackInFlight(state: RunState): Record<number, EpisodeFetchState> {
  const episodes: Record<number, EpisodeFetchState> = {};
  for (const [n, ep] of Object.entries(state.episodes)) {
    episodes[Number(n)] = ep.status === "fetching" ? { status: "pending" } : ep;
  }
  return episodes;
}

export function runReducer(state: RunState, ev: RunEvent): RunState {
  switch (ev.type) {
    case "uploading":
      return withEpisode(state, ev.episode, { status: "uploading" });
    case "fetching":
      return withEpisode(state, ev.episode, { status: "fetching" });
    case "fetched":
      return {
        ...withEpisode(state, ev.episode, {
          status: "done",
          payload: ev.payload,
        }),
        sampleMs: [...state.sampleMs, ev.elapsedMs],
      };
    case "notFound":
      return withEpisode(state, ev.episode, { status: "needsUpload" });
    case "failed":
      return withEpisode(state, ev.episode, {
        status: "error",
        fault: ev.fault,
      });
    case "uploaded":
      return withEpisode(state, ev.episode, {
        status: "done",
        payload: ev.payload,
      });
    case "retry":
      return withEpisode(state, ev.episode, { status: "pending" });
    case "noKey":
      return {
        ...state,
        halt: { kind: "noKey" },
        episodes: rollBackInFlight(state),
      };
    case "quota":
      return {
        ...state,
        halt: { kind: "quota", fault: ev.fault },
        episodes: rollBackInFlight(state),
      };
    case "resume":
      return { ...state, halt: null };
  }
}

/** The next episode the sequential fetcher should take, or null (halted, or
 *  nothing pending — upload/error rows wait for the user). */
export function nextPending(state: RunState): number | null {
  if (state.halt !== null) return null;
  for (const n of state.order) {
    if (state.episodes[n]?.status === "pending") return n;
  }
  return null;
}

export function doneCount(state: RunState): number {
  return state.order.filter((n) => state.episodes[n]?.status === "done").length;
}

/** Episodes whose subtitles came from the user's own file rather than the
 *  provider — this run's uploads AND cached ones the cloud served instead of
 *  querying OpenSubtitles (v0.37.0).
 *
 *  The run offers to replace exactly these. The upload control is otherwise
 *  gated on a 404, and a cached file answers 200, so without this a wrong
 *  upload silently feeds every future simulation of the season with no way
 *  back. Payloads from a pre-0.37 cloud carry no `source` and count as
 *  provider-sourced. */
export function cachedUploadEpisodes(state: RunState): number[] {
  return state.order.filter((n) => {
    const ep = state.episodes[n];
    return ep?.status === "done" && ep.payload.source === "upload";
  });
}

/**
 * Every episode's payload in season order — or null while any is unresolved.
 */
export function payloads(state: RunState): EpisodeSubtitlesPayload[] | null {
  const out: EpisodeSubtitlesPayload[] = [];
  for (const n of state.order) {
    const ep = state.episodes[n];
    if (ep?.status !== "done") return null;
    out.push(ep.payload);
  }
  return out;
}
