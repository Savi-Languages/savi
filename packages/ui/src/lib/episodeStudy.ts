import {
  applyKnownVocabulary,
  refreshKnownVocabulary,
} from "./knownVocabulary";
import { accountScope } from "./accountSubject";
import { knowledgeRevision } from "./knowledgeChanges";
import { transcriptLanguage } from "./languageTag";
import { api, daemonApi } from "./instances";
import { ApiError } from "./api";
import { toSaviError } from "./saviError";
import { resolveSidecar } from "./audioSource";
import type { LibraryEpisode } from "./driveLibrary";
import type {
  AnnotatedResponse,
  AnnotatedToken,
  Sidecar,
  SynthesisReport,
} from "./types";

export const studyAccountScope = () =>
  JSON.stringify([api.baseUrl, accountScope(api.token)]);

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
export type StudyEpisodeIdentity = Pick<
  LibraryEpisode,
  "source" | "id" | "lang"
>;
export type StudyTranscript = Pick<Sidecar, "lang"> & {
  lines: Array<Pick<Sidecar["lines"][number], "index" | "text">>;
};
let unavailable:
  | {
      server: string;
      account: string;
      until: number;
      error: ApiError;
    }
  | undefined;
export function studyEpisode(episode: LibraryEpisode): Promise<EpisodeStudy>;
export function studyEpisode(
  episode: StudyEpisodeIdentity,
  sidecar: StudyTranscript,
): Promise<EpisodeStudy>;
export async function studyEpisode(
  episode: StudyEpisodeIdentity,
  sidecar?: StudyTranscript,
): Promise<EpisodeStudy> {
  if (episode.source === "daemon") {
    const [annotated, synthesis] = await Promise.all([
      daemonApi.getAnnotated(episode.id),
      daemonApi.getSynthesis(episode.id),
    ]);
    await refreshKnownVocabulary();
    return { annotated: applyKnownVocabulary(annotated), synthesis };
  }
  const account = studyAccountScope();
  if (
    unavailable &&
    unavailable.account === account &&
    unavailable.server === api.baseUrl &&
    unavailable.until > Date.now()
  )
    throw unavailable.error;
  const transcript =
    sidecar ?? (await resolveSidecar(episode as LibraryEpisode));
  if (account !== studyAccountScope())
    throw Error("Account changed while loading the transcript");
  const base = api.baseUrl;
  const revision = knowledgeRevision();
  const body = {
    episodeId: episode.id,
    lang: transcriptLanguage(transcript.lang, episode.lang) ?? "und",
    lines: transcript.lines.map(({ index, text }) => ({ index, text })),
  };
  const key = JSON.stringify([base, account, revision, body]);
  const existing = pending.get(key);
  if (existing) return existing;
  const task = api
    .postJson<EpisodeStudy>("/v2/study/episode", body)
    .then((result) => {
      if (
        studyAccountScope() !== account ||
        api.baseUrl !== base ||
        knowledgeRevision() !== revision
      )
        throw Error("Account changed while analyzing the episode");
      return result;
    })
    .catch((error: unknown) => {
      // Older deployments lack this route. Avoid uploading the same
      // transcript on every flag while allowing a later release to recover.
      if (
        studyAccountScope() === account &&
        api.baseUrl === base &&
        missingStudyRoute(error)
      )
        unavailable = {
          server: base,
          account,
          until: Date.now() + 120_000,
          error,
        };
      throw error;
    })
    .finally(() => pending.delete(key));
  pending.set(key, task);
  return task;
}

// Weak references keep coverage revisions tied to the mounted annotation, never
// a process-wide transcript archive. Unsupported deployments are retried after
// five minutes, without falling back to a large automatic analysis request.
type CoverageIdentity = {
  scope: string;
  lang: string;
  revision: string;
  termsKey?: string;
};
const coverageRevisions = new WeakMap<AnnotatedResponse, CoverageIdentity>();
let unsupported: { scope: string; until: number } | null = null;
export async function refreshEpisodeCoverage(
  annotated: AnnotatedResponse,
  episode: StudyEpisodeIdentity,
  sidecar: StudyTranscript,
  explicit = false,
): Promise<AnnotatedResponse> {
  if (episode.source === "daemon") {
    // The local daemon has no bandwidth charge. Refresh only explicit edits;
    // passive playback should not recompute a whole local transcript either.
    await refreshKnownVocabulary();
    return explicit
      ? (await studyEpisode(episode, sidecar)).annotated
      : applyKnownVocabulary(annotated);
  }
  const scope = studyAccountScope();
  const revision = knowledgeRevision();
  if (unsupported?.scope === scope && Date.now() < unsupported.until)
    return explicit
      ? (await studyEpisode(episode, sidecar)).annotated
      : annotated;
  const terms: { lemma: string; surface: string; reportable: boolean }[] = [];
  const indexes = new Map<string, number>();
  const tokenKey = (t: AnnotatedToken) =>
    JSON.stringify([t.lemma, t.text, t.reportable ?? true]);
  for (const line of annotated.lines)
    for (const token of line.tokens) {
      if (!token.lemma) continue;
      const key = tokenKey(token);
      if (!indexes.has(key)) {
        indexes.set(key, terms.length);
        terms.push({
          lemma: token.lemma,
          surface: token.text,
          reportable: token.reportable ?? true,
        });
      }
    }
  if (!terms.length) return annotated;
  const encoder = new TextEncoder();
  let bytes = 0;
  const exceedsLimits =
    terms.length > 10_000 ||
    terms.some((term) => {
      const lemma = encoder.encode(term.lemma).length;
      const surface = encoder.encode(term.surface).length;
      bytes += lemma + surface;
      return lemma > 1_000 || surface > 1_000 || bytes > 500_000;
    });
  if (exceedsLimits)
    return explicit
      ? (await studyEpisode(episode, sidecar)).annotated
      : annotated;
  try {
    type Response = {
      revision?: string;
      termsKey?: string;
      termsRequired?: boolean;
      labels?: {
        bucket: AnnotatedToken["bucket"] | null;
        status?: AnnotatedToken["status"] | null;
      }[];
    };
    const lang = transcriptLanguage(sidecar.lang, episode.lang) ?? "und";
    const saved = coverageRevisions.get(annotated);
    const identity =
      saved?.scope === scope && saved.lang === lang ? saved : undefined;
    let response: Response;
    try {
      response = await api.postJson<Response>("/v2/study/coverage", {
        lang,
        ...(identity?.termsKey ? { termsKey: identity.termsKey } : { terms }),
        previous: identity?.revision,
        fresh: explicit,
      });
    } catch (error) {
      if (
        !identity?.termsKey ||
        !(error instanceof ApiError) ||
        ![400, 422].includes(error.status)
      )
        throw error;
      // Older coverage revision requires terms.
      response = { termsRequired: true };
    }
    if (response.termsRequired) {
      if (scope !== studyAccountScope() || knowledgeRevision() !== revision)
        throw Error("Knowledge scope changed");
      // Instance replacement/eviction is expected. Resend once, never loop.
      response = await api.postJson<Response>("/v2/study/coverage", {
        lang,
        terms,
        previous: identity?.revision,
        fresh: explicit,
      });
    }
    if (scope !== studyAccountScope() || knowledgeRevision() !== revision)
      throw Error("Knowledge scope changed");
    if (
      typeof response.revision !== "string" ||
      (response.labels && response.labels.length !== terms.length)
    )
      throw Error("Invalid coverage response");
    if (!response.labels) {
      if (identity?.revision !== response.revision)
        throw Error("Missing coverage labels");
      coverageRevisions.set(annotated, {
        scope,
        lang,
        revision: response.revision,
        termsKey: response.termsKey,
      });
      return annotated;
    }
    const labels = response.labels;
    const next = {
      ...annotated,
      lines: annotated.lines.map((line) => ({
        ...line,
        tokens: line.tokens.map((token) => {
          if (!token.lemma) return token;
          const label = labels[indexes.get(tokenKey(token))!];
          return {
            ...token,
            bucket: label.bucket ?? undefined,
            ...(label.status !== undefined
              ? { status: label.status ?? undefined }
              : {}),
          };
        }),
      })),
    };
    coverageRevisions.set(next, {
      scope,
      lang,
      revision: response.revision,
      termsKey: response.termsKey,
    });
    return next;
  } catch (error) {
    if (
      error instanceof ApiError &&
      (error.status === 404 || error.status === 501)
    ) {
      if (scope !== studyAccountScope() || knowledgeRevision() !== revision)
        throw Error("Knowledge scope changed");
      unsupported = { scope, until: Date.now() + 300_000 };
      return explicit
        ? (await studyEpisode(episode, sidecar)).annotated
        : annotated;
    }
    throw error;
  }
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
