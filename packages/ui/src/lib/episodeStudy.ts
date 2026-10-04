import { knowledgeRevision } from "./knowledgeChanges";
import { api, daemonApi } from "./instances";
import { resolveSidecar } from "./audioSource";
import type { LibraryEpisode } from "./driveLibrary";
import type { AnnotatedResponse, Sidecar, SynthesisReport } from "./types";

export interface EpisodeStudy {
  annotated: AnnotatedResponse;
  synthesis: SynthesisReport;
}
// Only share in-flight work; knowledge can change between visits.
const pending = new Map<string, Promise<EpisodeStudy>>();
export type StudyEpisodeIdentity = Pick<LibraryEpisode, "source" | "id" | "lang">;
export type StudyTranscript = Pick<Sidecar, "lang"> & {
  lines: Array<Pick<Sidecar["lines"][number], "index" | "text">>;
};
export function studyEpisode(episode: LibraryEpisode): Promise<EpisodeStudy>;
export function studyEpisode(episode: StudyEpisodeIdentity, sidecar: StudyTranscript): Promise<EpisodeStudy>;
export async function studyEpisode(
  episode: StudyEpisodeIdentity,
  sidecar?: StudyTranscript,
): Promise<EpisodeStudy> {
  if (episode.source === "daemon") {
    const [annotated, synthesis] = await Promise.all([
      daemonApi.getAnnotated(episode.id),
      daemonApi.getSynthesis(episode.id),
    ]);
    return { annotated, synthesis };
  }
  const transcript = sidecar ?? (await resolveSidecar(episode as LibraryEpisode));
  const token = api.token;
  const base = api.baseUrl;
  const revision = knowledgeRevision();
  const body = {
    episodeId: episode.id,
    lang: episode.lang ?? transcript.lang,
    lines: transcript.lines.map(({ index, text }) => ({ index, text })),
  };
  const key = JSON.stringify([base, token, revision, body]);
  const existing = pending.get(key);
  if (existing) return existing;
  const task = api
    .postJson<EpisodeStudy>("/v2/study/episode", body)
    .then((result) => {
      if (api.token !== token || api.baseUrl !== base || knowledgeRevision() !== revision)
        throw Error("Account changed while analyzing the episode");
      return result;
    })
    .finally(() => pending.delete(key));
  pending.set(key, task);
  return task;
}

/** A flag is explicit learner intent. Analyze first; never invent encounters. */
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
