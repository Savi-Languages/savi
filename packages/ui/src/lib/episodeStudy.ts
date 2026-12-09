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

function missingStudyRoute(error: unknown): error is ApiError {
  return (
    error instanceof ApiError &&
    [404, 405].includes(error.status) &&
    error.url?.endsWith("/v2/study/episode") === true &&
    !error.code
  );
}
export function hasTranscriptFallback(error: unknown): boolean {
  return (
    missingStudyRoute(error) ||
    (error instanceof ApiError &&
      ([0, 408, 429].includes(error.status) || error.status >= 500))
  );
}

export function episodeStudyFault(error: unknown, component: string) {
  const missing = missingStudyRoute(error);
  return toSaviError(error, {
    component,
    code: missing ? "episode_study_unavailable" : "synthesis_unloadable",
  });
}
// Only share in-flight work; knowledge can change between visits.
const pending = new Map<string, Promise<EpisodeStudy>>();
let unavailable:
  | {
      server: string;
      account: typeof api.token;
      until: number;
      error: ApiError;
    }
  | undefined;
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
  const token = api.token;
  const server = api.baseUrl;
  if (
    unavailable &&
    unavailable.server === server &&
    unavailable.account === token &&
    Date.now() < unavailable.until
  )
    throw unavailable.error;
  const transcript = sidecar ?? (await resolveSidecar(episode));
  if (api.token !== token || api.baseUrl !== server)
    throw Error("Account changed while loading subtitles");
  const body = {
    episodeId: episode.id,
    lang: episode.lang ?? transcript.lang,
    lines: transcript.lines.map(({ index, text }) => ({ index, text })),
  };
  const key = JSON.stringify([server, token, body]);
  const existing = pending.get(key);
  if (existing) return existing;
  const task = api
    .postJson<EpisodeStudy>("/v2/study/episode", body)
    .then((result) => {
      if (api.token !== token || api.baseUrl !== server)
        throw Error("Account changed while analyzing the episode");
      return result;
    })
    .catch((error: unknown) => {
      // Older deployments lack this route. Avoid uploading the same
      // transcript on every flag while allowing a later release to recover.
      if (
        api.token === token &&
        api.baseUrl === server &&
        missingStudyRoute(error)
      )
        unavailable = {
          server,
          account: token,
          until: Date.now() + 120_000,
          error,
        };
      throw error;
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
  return Array.from(new Set(lemmas), (lemma) => ({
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
