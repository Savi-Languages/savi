import {useEffect, useMemo, useState, useSyncExternalStore} from 'react';
import {api, daemonApi} from './instances';
import {studyEpisode, type StudyEpisodeIdentity, type StudyTranscript} from './episodeStudy';
import {knowledgeRevision, subscribeKnowledge} from './knowledgeChanges';
import type {LibraryEpisode} from './driveLibrary';
import type {AnnotatedToken, Sidecar} from './types';

/** Semantic inputs prevent metadata polling from repeating full analysis.
 * Keep explicit corrections immediate and bound external knowledge staleness
 * without relying on incidental library polls. No long-lived result cache. */
export function useEpisodeStudy(episode: LibraryEpisode, sidecar: Sidecar | null, enabled: boolean, retry: number) {
  const revision = useSyncExternalStore(subscribeKnowledge, knowledgeRevision);
  const [tick, setTick] = useState(0);
  const transcript = useMemo(() => JSON.stringify(sidecar ? {
    lang: sidecar.lang, lines: sidecar.lines.map(({index, text}) => ({index, text})),
  } : null), [sidecar]);
  const key = useMemo(() => JSON.stringify(transcript !== "null" ? {
    episode: {source: episode.source, id: episode.id, lang: episode.lang},
    sidecar: JSON.parse(transcript),
  } : null), [transcript, episode.source, episode.id, episode.lang]);
  // Only the fields used by studyEpisode are supplied; timestamps and display
  // metadata do not alter the vocabulary analysis.
  const input = useMemo(() => JSON.parse(key) as {episode: StudyEpisodeIdentity; sidecar: StudyTranscript} | null, [key]);
  const scope = JSON.stringify([api.baseUrl, api.token, daemonApi.baseUrl, daemonApi.token]);
  const [state, setState] = useState({key: '', annotated: new Map<number, AnnotatedToken[]>(), studyError: null as string | null});
  const stateKey = useMemo(() => JSON.stringify([key, scope, enabled, revision, retry]), [key, scope, enabled, revision, retry]);
  useEffect(() => {
    if (!enabled || !input) return;
    let last = Date.now();
    const refresh = () => {
      if (!document.hidden && Date.now() - last >= 60_000) {
        last = Date.now(); setTick(n => n + 1);
      }
    };
    const timer = setInterval(refresh, 60_000);
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => { clearInterval(timer); window.removeEventListener('focus', refresh); document.removeEventListener('visibilitychange', refresh); };
  }, [enabled, input, revision, retry, scope]);
  useEffect(() => {
    if (!enabled || !input) return;
    let cancelled = false;
    studyEpisode(input.episode, input.sidecar).then(({annotated}) => {
      if (!cancelled) setState({key: stateKey, annotated: new Map(annotated.lines.map(line => [line.index, line.tokens])), studyError: null});
    }).catch(() => {
      if (!cancelled) setState({key: stateKey, annotated: new Map(), studyError: 'Word tools could not load. You can still listen to the recording.'});
    });
    return () => { cancelled = true; };
  }, [input, enabled, stateKey, tick]);
  // Do not display a prior episode/account's labels while its replacement loads.
  return state.key === stateKey ? state : {annotated: new Map<number, AnnotatedToken[]>(), studyError: null};
}
