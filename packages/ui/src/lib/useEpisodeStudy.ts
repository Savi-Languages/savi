import { accountScope, accountSubject } from "./accountSubject";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { api, daemonApi } from "./instances";
import {
  studyEpisode,
  refreshEpisodeCoverage,
  studyAccountScope,
  type StudyEpisodeIdentity,
  type StudyTranscript,
} from "./episodeStudy";
import { knowledgeRevision, subscribeKnowledge } from "./knowledgeChanges";
import { matchesTrackLanguage, transcriptLanguage } from "./languageTag";
import type { LibraryEpisode } from "./driveLibrary";
import type { AnnotatedResponse, AnnotatedToken, Sidecar } from "./types";

type FlagLemmas = ReadonlyMap<
  number,
  { owner: string; lemmas: readonly string[] }
>;

/** Flag analysis stays with the account that requested it. */
function flagLemmasOf(
  annotated: AnnotatedResponse,
  owner: string | null,
): FlagLemmas {
  const flags = new Map<number, { owner: string; lemmas: readonly string[] }>();
  if (owner !== null)
    for (const line of annotated.lines)
      if (line.flagLemmas !== undefined)
        flags.set(line.index, { owner, lemmas: line.flagLemmas });
  return flags;
}

/** One transcript per mounted consumer; only small knowledge labels refresh.
 * Minimized/hidden consumers do no work. No transcript survives account
 * changes.
 */
export function useEpisodeStudy(
  episode: LibraryEpisode,
  sidecar: Sidecar | null,
  enabled: boolean,
  retry: number,
  active = true,
) {
  const revision = useSyncExternalStore(subscribeKnowledge, knowledgeRevision);
  const busy = useRef<{ attempt: string } | null>(null);
  const [wake, setWake] = useState(0);
  const lastWake = useRef(-Infinity);
  const [visible, setVisible] = useState(() => !document.hidden);
  const transcript = useMemo(
    () =>
      JSON.stringify(
        sidecar
          ? {
              lang: sidecar.lang,
              lines: sidecar.lines.map(({ index, text }) => ({ index, text })),
            }
          : null,
      ),
    [sidecar],
  );
  const key = useMemo(
    () =>
      JSON.stringify(
        transcript !== "null"
          ? {
              episode: {
                source: episode.source,
                id: episode.id,
                lang: episode.lang,
              },
              sidecar: JSON.parse(transcript),
            }
          : null,
      ),
    [transcript, episode.source, episode.id, episode.lang],
  );
  const input = useMemo(
    () =>
      JSON.parse(key) as {
        episode: StudyEpisodeIdentity;
        sidecar: StudyTranscript;
      } | null,
    [key],
  );
  const scope = JSON.stringify([
    studyAccountScope(),
    daemonApi.baseUrl,
    accountScope(daemonApi.token),
  ]);
  const cacheKey = useMemo(() => JSON.stringify([key, scope]), [key, scope]);
  const failed = useRef<{ attempt: string; retryAt: number } | null>(null);
  const cache = useRef<{
    key: string;
    annotated: AnnotatedResponse;
    revision: number;
    retry: number;
  } | null>(null);
  const [state, setState] = useState({
    key: "",
    annotated: new Map<number, AnnotatedToken[]>(),
    flagLemmas: new Map() as FlagLemmas,
    studyError: null as string | null,
  });
  useEffect(() => {
    const onVisibility = () => {
      if (!document.hidden) lastWake.current = Date.now();
      setVisible(!document.hidden);
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);
  useEffect(() => {
    if (!enabled || !active || !visible || !input) return;
    // Refresh on return, never on a repeating clock. Coalesce browser focus
    // bursts; hidden/minimized consumers and in-flight requests stay quiet.
    const onFocus = () => {
      if (
        document.hidden ||
        !cache.current ||
        busy.current ||
        Date.now() - lastWake.current < 1000
      )
        return;
      lastWake.current = Date.now();
      setWake((n) => n + 1);
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [enabled, active, visible, input, scope]);
  // Visibility controls starting work, not the lifetime of an already paid-for
  // result. Content, account, knowledge and explicit retry still fence it.
  const lifetime = useRef({ cancelled: false });
  useEffect(() => {
    const current = { cancelled: false };
    lifetime.current = current;
    return () => {
      current.cancelled = true;
      busy.current = null;
    };
  }, [cacheKey, revision, retry, enabled]);
  useEffect(() => {
    if (cache.current?.key !== cacheKey) cache.current = null;
    if (!enabled || !active || !visible || !input) return;
    const attempt = JSON.stringify([cacheKey, revision, retry]);
    if (
      (failed.current?.attempt === attempt &&
        Date.now() < failed.current.retryAt) ||
      busy.current?.attempt === attempt
    )
      return;
    const current = lifetime.current;
    const previous = cache.current;
    const explicit =
      !!previous &&
      (previous.revision !== revision || previous.retry !== retry);
    const work = { attempt };
    busy.current = work;
    let owner: string | null;
    try {
      owner = accountSubject(api.token);
    } catch {
      owner = null;
    }
    const task = previous
      ? refreshEpisodeCoverage(
          previous.annotated,
          input.episode,
          input.sidecar,
          explicit,
        )
      : studyEpisode(input.episode, input.sidecar).then((r) => r.annotated);
    task
      .then((annotated) => {
        if (current.cancelled) return;
        const lang = transcriptLanguage(input.sidecar.lang, input.episode.lang);
        if (!matchesTrackLanguage(annotated.lang, lang))
          throw Error("Word labels do not match the transcript language.");
        failed.current = null;
        cache.current = { key: cacheKey, annotated, revision, retry };
        setState({
          key: cacheKey,
          annotated: new Map(
            annotated.lines.map((line) => [line.index, line.tokens]),
          ),
          flagLemmas: flagLemmasOf(annotated, owner),
          studyError: null,
        });
      })
      .catch(() => {
        if (!current.cancelled)
          failed.current = {
            attempt,
            retryAt: !previous || explicit ? Infinity : Date.now() + 300_000,
          };
        if (!current.cancelled)
          setState({
            key: cacheKey,
            flagLemmas: previous
              ? flagLemmasOf(previous.annotated, owner)
              : new Map(),
            annotated: previous
              ? new Map(
                  previous.annotated.lines.map((line) => [
                    line.index,
                    line.tokens,
                  ]),
                )
              : new Map(),
            studyError:
              "Word tools could not refresh. You can still listen to the " +
              "recording.",
          });
      })
      .finally(() => {
        if (busy.current === work) busy.current = null;
      });
  }, [input, enabled, active, visible, cacheKey, revision, retry, wake]);
  return enabled && state.key === cacheKey
    ? state
    : {
        annotated: new Map<number, AnnotatedToken[]>(),
        flagLemmas: new Map() as FlagLemmas,
        studyError: null,
      };
}
