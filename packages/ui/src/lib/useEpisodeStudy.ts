import {accountScope} from "./accountSubject";
import {useEffect, useMemo, useRef, useState, useSyncExternalStore} from 'react';
import {daemonApi} from './instances';
import {studyEpisode, refreshEpisodeCoverage, studyAccountScope, type StudyEpisodeIdentity, type StudyTranscript} from './episodeStudy';
import {knowledgeRevision, subscribeKnowledge} from './knowledgeChanges';
import type {LibraryEpisode} from './driveLibrary';
import type {AnnotatedResponse, AnnotatedToken, Sidecar} from './types';

/** One transcript per mounted consumer; only small knowledge labels refresh.
 * Minimized/hidden consumers do no work. No transcript survives account changes. */
export function useEpisodeStudy(episode: LibraryEpisode, sidecar: Sidecar | null, enabled: boolean, retry: number, active = true) {
  const revision = useSyncExternalStore(subscribeKnowledge, knowledgeRevision);
  const busy = useRef<object | null>(null);
  const [wake, setWake] = useState(0);
  const [visible, setVisible] = useState(() => !document.hidden);
  const transcript = useMemo(() => JSON.stringify(sidecar ? {
    lang: sidecar.lang, lines: sidecar.lines.map(({index, text}) => ({index, text})),
  } : null), [sidecar]);
  const key = useMemo(() => JSON.stringify(transcript !== "null" ? {
    episode: {source: episode.source, id: episode.id, lang: episode.lang},
    sidecar: JSON.parse(transcript),
  } : null), [transcript, episode.source, episode.id, episode.lang]);
  const input = useMemo(() => JSON.parse(key) as {episode: StudyEpisodeIdentity; sidecar: StudyTranscript} | null, [key]);
  const scope = JSON.stringify([studyAccountScope(), daemonApi.baseUrl, accountScope(daemonApi.token)]);
  const cacheKey = useMemo(() => JSON.stringify([key, scope]), [key, scope]);
  const failed = useRef<string | null>(null);
  const cache = useRef<{key: string; annotated: AnnotatedResponse; revision: number; retry: number} | null>(null);
  const [state, setState] = useState({key: '', annotated: new Map<number, AnnotatedToken[]>(), studyError: null as string | null});
  useEffect(() => {
    const onVisibility = () => { setVisible(!document.hidden); };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, []);
  useEffect(() => {
    if (!enabled || !active || !visible || !input) return;
    const timer = window.setInterval(() => {
      if (cache.current && !busy.current) setWake(n => n + 1);
    }, 60_000);
    return () => window.clearInterval(timer);
  }, [enabled, active, visible, input, scope]);
  useEffect(() => {
    if (cache.current?.key !== cacheKey) cache.current = null;
    if (!enabled || !active || !visible || !input) return;
    const attempt = JSON.stringify([cacheKey, revision, retry]);
    if (failed.current === attempt) return;
    let cancelled = false;
    const previous = cache.current;
    const explicit = !!previous && (previous.revision !== revision || previous.retry !== retry);
    const work = {}; busy.current = work;
    const task = previous
      ? refreshEpisodeCoverage(previous.annotated, input.episode, input.sidecar, explicit)
      : studyEpisode(input.episode, input.sidecar).then(r => r.annotated);
    task.then(annotated => {
      if (cancelled) return;
      failed.current = null;
      cache.current = {key: cacheKey, annotated, revision, retry};
      setState({key: cacheKey, annotated: new Map(annotated.lines.map(line => [line.index, line.tokens])), studyError: null});
    }).catch(() => {
      if (!cancelled) failed.current = attempt;
      if (!cancelled) setState({key: cacheKey, annotated: previous ? new Map(previous.annotated.lines.map(line => [line.index, line.tokens])) : new Map(),
        studyError: 'Word tools could not refresh. You can still listen to the recording.'});
    }).finally(() => { if (busy.current === work) busy.current = null; });
    return () => { cancelled = true; };
  }, [input, enabled, active, visible, cacheKey, revision, retry, wake]);
  return enabled && state.key === cacheKey ? state : {annotated: new Map<number, AnnotatedToken[]>(), studyError: null};
}
