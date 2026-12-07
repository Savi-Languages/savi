import { api, daemonApi } from "./instances";
import { ApiError } from "./api";
import { toSaviError } from "./saviError";
import { resolveSidecar } from "./audioSource";
import type { LibraryEpisode } from "./driveLibrary";
import type { AnnotatedResponse, Sidecar, SynthesisReport } from "./types";

export interface EpisodeStudy {
  annotated: AnnotatedResponse;
  synthesis: SynthesisReport;
}

export function episodeStudyFault(error: unknown, component: string) {
  const missing =
    error instanceof ApiError &&
    error.status === 404 &&
    error.url?.endsWith("/v2/study/episode") &&
    !error.code;
  return toSaviError(error, {
    component,
    code: missing ? "episode_study_unavailable" : "synthesis_unloadable",
  });
}
// Only share in-flight work; knowledge can change between visits.
const pending = new Map<string, Promise<EpisodeStudy>>();
export async function studyEpisode(
  episode: LibraryEpisode,
  sidecar?: Sidecar,
): Promise<EpisodeStudy> {
  if (episode.source === "daemon") {
    const [annotated, synthesis] = await Promise.all([
      daemonApi.getAnnotated(episode.id),
      daemonApi.getSynthesis(episode.id),
    ]);
    return { annotated, synthesis };
  }
  const transcript = sidecar ?? (await resolveSidecar(episode));
  const token = api.token;
  const body = {
    episodeId: episode.id,
    lang: episode.lang ?? transcript.lang,
    lines: transcript.lines.map(({ index, text }) => ({ index, text })),
  };
  const key = JSON.stringify([token, body]);
  const existing = pending.get(key);
  if (existing) return existing;
  const task = api
    .postJson<EpisodeStudy>("/v2/study/episode", body)
    .then((result) => {
      if (api.token !== token)
        throw Error("Account changed while analyzing the episode");
      return result;
    })
    .finally(() => pending.delete(key));
  pending.set(key, task);
  return task;
}

/**
 * A flag is explicit learner intent. Analyze first; never invent encounters.
 */
export function flaggedActions(
  lang: string,
  episodeId: string,
  lineIndex: number,
  lemmas: readonly string[],
  now = Date.now(),
) {
  return lemmas.map((lemma) => ({
    id: crypto.randomUUID(),
    kind: "flagged",
    lang,
    lemma,
    pos: null,
    intervalDays: null,
    source: `episode:${episodeId}:line:${lineIndex}`,
    occurredAtMs: now,
    createdAtMs: now,
  }));
}
