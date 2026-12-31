import { showOf } from "../../lib/episodeDisplay";
import type { SubtitleCue } from "../../lib/episodeReading";
import { episodeStudySubtitles } from "../../lib/episodeReadingLibrary";
import {
  episodeWordStudy,
  type EpisodeStudyGroup,
} from "../../lib/episodeWordStudy";
import { flagEpisodeLine } from "../../lib/flagEpisodeLine";
import { useReadingPreferences } from "../../lib/readingPreferences";
import { ReadingRepository } from "../../lib/readingRepository";
import { ReadingStudyCache } from "../../lib/readingStudyCache";
import { readingTokens, type ReadingToken } from "../../lib/readingStudy";
import { suspendDistantTranscriptRows } from "../../lib/studyTranscriptLayout";
import {
  groupTranscriptLines,
  transcriptGroupText,
} from "../../lib/transcriptGrouping";
import type { AnnotatedToken, Sidecar, SidecarLine } from "../../lib/types";
import type {
  usePlayerElement,
  usePlaybackSession,
} from "./playerElementState";
import type { usePlayerRecovery } from "./playerRecovery";
import type {
  usePlayerTranscript,
  usePlayerViewport,
} from "./playerTranscript";
import type { usePlayerTransport } from "./playerTransport";
import type { usePlayerControls } from "./playerViewState";
import type { PlayerViewProps } from "./playerViewTypes";
import { useTranscriptStudy } from "./useTranscriptStudy";
import {
  useTranscriptTranslations,
  useVisibleTranslations,
} from "./useTranscriptTranslations";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
} from "react";

interface PlayerStudyStateOptions {
  episode: PlayerViewProps["episode"];
  accountId: PlayerViewProps["accountId"];
  transcript: Pick<ReturnType<typeof usePlayerTranscript>, "sidecar">;
  minimized: boolean;
}

export function usePlayerStudyState({
  episode,
  accountId,
  transcript,
  minimized,
}: PlayerStudyStateOptions) {
  const { sidecar } = transcript;

  const study = useTranscriptStudy(episode, sidecar, minimized);
  const { annotated, flagLemmas, localWords } = study;

  const [definition, setDefinition] = useState<{
    line: SidecarLine;
    token: ReadingToken;
    tokens: ReadingToken[];
    studyGroup?: EpisodeStudyGroup;
  } | null>(null);
  const [studyNotice, setStudyNotice] = useState("");
  const [knownLemmas, setKnownLemmas] = useState<ReadonlySet<string>>(
    new Set(),
  );
  const studyRepository = useMemo(() => new ReadingRepository(), [accountId]);
  const studyPreferences = useReadingPreferences(studyRepository.scope);
  const loadStudyTrack = useMemo(() => {
    let track: Promise<SubtitleCue[]> | undefined;
    return () => {
      if (!sidecar) return Promise.resolve([]);
      track ??= episodeStudySubtitles(
        episode,
        sidecar,
        studyRepository.scope,
      ).catch(() => {
        track = undefined;
        return [];
      });
      return track;
    };
  }, [episode, sidecar, studyRepository.scope]);
  return {
    study,
    annotated,
    flagLemmas,
    localWords,
    definition,
    setDefinition,
    studyNotice,
    setStudyNotice,
    knownLemmas,
    setKnownLemmas,
    studyRepository,
    studyPreferences,
    loadStudyTrack,
  };
}

interface PlayerTranslationsOptions {
  episode: PlayerViewProps["episode"];
  element: Pick<ReturnType<typeof usePlayerElement>, "sourceLang">;
  studyState: Pick<
    ReturnType<typeof usePlayerStudyState>,
    "studyRepository" | "setDefinition" | "setStudyNotice"
  >;
  transcript: Pick<ReturnType<typeof usePlayerTranscript>, "sidecar">;
}

export function usePlayerTranslations({
  transcript,
  episode,
  element,
  studyState,
}: PlayerTranslationsOptions) {
  const { sourceLang } = element;
  const { studyRepository, setDefinition, setStudyNotice } = studyState;

  // Synced and local episodes use the same analyzer and learning buckets.
  const daemonBacked = episode.source === "daemon";

  const { translations, translationTarget, ensureTranslation } =
    useTranscriptTranslations(
      episode.id,
      sourceLang,
      studyRepository,
      transcript.sidecar,
      setDefinition,
      setStudyNotice,
    );
  return { daemonBacked, translations, translationTarget, ensureTranslation };
}

interface PlayerStudyActionsOptions {
  element: Pick<
    ReturnType<typeof usePlayerElement>,
    "audioRef" | "sourceLang" | "captionControl"
  >;
  translation: Pick<
    ReturnType<typeof usePlayerTranslations>,
    "translations" | "translationTarget"
  >;
  session: Pick<
    ReturnType<typeof usePlaybackSession>,
    "subtitleBoundaryRef" | "sentencePreviewRef"
  >;
  studyState: Pick<
    ReturnType<typeof usePlayerStudyState>,
    | "setDefinition"
    | "studyRepository"
    | "annotated"
    | "setStudyNotice"
    | "localWords"
    | "knownLemmas"
    | "flagLemmas"
  >;
  transcript: Pick<
    ReturnType<typeof usePlayerTranscript>,
    "sidecar" | "dialogue" | "episodeLang" | "showTranslations"
  >;
  recovery: Pick<ReturnType<typeof usePlayerRecovery>, "pausePlayback">;
  episode: PlayerViewProps["episode"];
  viewState: Pick<
    ReturnType<typeof usePlayerControls>,
    | "setFlagGroup"
    | "activeIndex"
    | "saveMoment"
    | "setSessionFlags"
    | "finding"
    | "listen"
  >;
  transport: Pick<ReturnType<typeof usePlayerTransport>, "playSentencePreview">;
}

export function usePlayerStudyActions({
  translation,
  element,
  session,
  studyState,
  transcript,
  recovery,
  episode,
  viewState,
  transport,
}: PlayerStudyActionsOptions) {
  const { audioRef, sourceLang, captionControl } = element;
  const { translations, translationTarget } = translation;
  const { finding, listen } = viewState;
  const { showTranslations } = transcript;
  const { subtitleBoundaryRef, sentencePreviewRef } = session;
  const {
    setDefinition,
    studyRepository,
    annotated,
    setStudyNotice,
    localWords,
    knownLemmas,
    flagLemmas,
  } = studyState;
  const { sidecar, dialogue, episodeLang } = transcript;
  const { pausePlayback } = recovery;
  const { setFlagGroup, activeIndex, saveMoment, setSessionFlags } = viewState;
  const { playSentencePreview } = transport;

  const closeDefinition = () => {
    const audio = audioRef.current;
    if (audio) subtitleBoundaryRef.current.clear(audio);
    sentencePreviewRef.current?.cancel();
    setDefinition(null);
  };

  const transcriptGroups = useMemo(
    () => groupTranscriptLines(sidecar?.lines ?? [], dialogue),
    [sidecar, dialogue],
  );
  const search = useMemo(
    () =>
      finding && translationTarget && transcriptGroups.length
        ? { studyRepository, sourceLang, translationTarget, transcriptGroups }
        : undefined,
    [finding, studyRepository, sourceLang, translationTarget, transcriptGroups],
  );
  const [cached, setCached] = useState<{
    search: NonNullable<typeof search>;
    values: Map<string, string>;
  }>();
  useEffect(() => {
    if (!search) return;
    let current = true;
    void new ReadingStudyCache(search.studyRepository)
      .episodeTranslations(
        search.sourceLang,
        search.translationTarget,
        search.transcriptGroups.map((group) =>
          transcriptGroupText(group.lines),
        ),
      )
      .then((values) => {
        if (current) setCached({ search, values });
      })
      .catch(() => {
        // Unavailable local storage must not disable text or reading matches.
      });
    return () => {
      current = false;
    };
  }, [search]);
  const searchTranslations = useMemo(() => {
    const result = new Map<number, string>();
    if (search)
      for (const group of search.transcriptGroups) {
        const text = transcriptGroupText(group.lines).trim();
        const entry = translations.get(text);
        const match =
          entry?.status === "ready"
            ? entry.text
            : cached?.search === search && cached.values.get(text);
        if (match)
          for (const line of group.lines) result.set(line.index, match);
      }
    return result;
  }, [search, cached, translations]);
  const openDefinition = useCallback(
    (line: SidecarLine, tokens: AnnotatedToken[], token: ReadingToken) => {
      const audio = audioRef.current;
      if (audio && annotated.has(line.index)) {
        subtitleBoundaryRef.current.armForDefinition(audio, line.endMs);
      } else pausePlayback();
      setStudyNotice("");
      const group = transcriptGroups.find((candidate) =>
        candidate.lines.includes(line),
      );
      if (
        sidecar &&
        group &&
        group.lines.length > 1 &&
        tokens.map((word) => word.text).join("") === line.text
      ) {
        let offset = 0;
        const tokenIndex = tokens.findIndex((word) => {
          const selected = token.textOffset === offset;
          offset += word.text.length;
          return selected;
        });
        if (tokenIndex >= 0) {
          const groupAnnotations = new Map<number, AnnotatedToken[]>();
          for (const cue of group.lines) {
            const words =
              cue === line
                ? tokens
                : (localWords.get(cue.index) ?? annotated.get(cue.index));
            if (words) groupAnnotations.set(cue.index, words);
          }
          const study = episodeWordStudy(
            episode,
            sourceLang,
            sidecar.lines,
            group,
            groupAnnotations,
            line.index,
            tokenIndex,
          );
          setDefinition({
            line,
            token: study.token,
            tokens: study.tokens,
            studyGroup: study.studyGroup,
          });
          return;
        }
      }
      setDefinition({
        line,
        tokens: readingTokens(line.text, undefined, tokens, episodeLang),
        token,
      });
    },
    [
      annotated,
      episode,
      episodeLang,
      localWords,
      pausePlayback,
      sidecar,
      sourceLang,
      transcriptGroups,
    ],
  );
  const displayAnnotations = useMemo(() => {
    if (!knownLemmas.size) return annotated;
    return new Map(
      [...annotated].map(([id, tokens]) => [
        id,
        tokens.map((token) =>
          token.lemma && knownLemmas.has(token.lemma)
            ? { ...token, bucket: "known" as const }
            : token,
        ),
      ]),
    );
  }, [annotated, knownLemmas]);

  const toggleFlags = useCallback((position: number) => {
    setFlagGroup((open) => (open === position ? undefined : position));
  }, []);

  const showLabelForView = showOf(episode);
  const titleForView = sidecar?.title ?? episode.title;
  const displayedIndex = dialogue?.[activeIndex] ?? activeIndex;
  const selectedCue = sidecar?.lines[displayedIndex];
  const lineToReplay = selectedCue ?? sidecar?.lines[0];
  const captionTranslation = useMemo(() => {
    if (
      !listen ||
      !showTranslations ||
      !translationTarget ||
      captionControl.mode === "full"
    )
      return;
    const group = transcriptGroups.find((g) =>
      g.positions.includes(displayedIndex),
    );
    if (!group || group.lines.length !== 1) return;
    const entry = translations.get(transcriptGroupText(group.lines));
    return entry?.status === "ready" ? entry.text : undefined;
  }, [
    listen,
    showTranslations,
    translationTarget,
    captionControl.mode,
    transcriptGroups,
    displayedIndex,
    translations,
  ]);
  const closeMoment = () => {
    sentencePreviewRef.current?.cancel();
    saveMoment(undefined);
  };
  const replayLine = (line: SidecarLine) => {
    void playSentencePreview(line).catch(() =>
      setStudyNotice("Could not play this line."),
    );
  };
  const markFlag = useCallback(
    async (line: SidecarLine, transcript: Sidecar) => {
      const result = await flagEpisodeLine(
        episode,
        transcript,
        line.index,
        annotated.has(line.index) ? flagLemmas.get(line.index) : undefined,
      );
      setSessionFlags((prev) => ({
        transcript,
        ids: new Set(prev?.transcript === transcript ? prev.ids : []).add(
          line.index,
        ),
      }));
      setStudyNotice(
        result === "bookmark"
          ? "Line saved to Review by episode."
          : "Line flagged for vocabulary review.",
      );
    },
    [annotated, episode, flagLemmas],
  );
  return {
    searchTranslations,
    captionTranslation,
    closeDefinition,
    transcriptGroups,
    openDefinition,
    displayAnnotations,
    toggleFlags,
    showLabelForView,
    titleForView,
    displayedIndex,
    selectedCue,
    lineToReplay,
    closeMoment,
    replayLine,
    markFlag,
  };
}

interface TranscriptModalOptions {
  studyState: Pick<ReturnType<typeof usePlayerStudyState>, "definition">;
  viewState: Pick<
    ReturnType<typeof usePlayerControls>,
    "playerSettingsOpen" | "moment" | "finding" | "attempt" | "availableRecall"
  >;
  viewport: Pick<ReturnType<typeof usePlayerViewport>, "transcriptRef">;
  transcript: Pick<ReturnType<typeof usePlayerTranscript>, "sidecar">;
}

export function useTranscriptModal({
  studyState,
  viewState,
  viewport,
  transcript,
}: TranscriptModalOptions) {
  const { definition } = studyState;
  const { attempt, availableRecall } = viewState;
  const { playerSettingsOpen, moment, finding } = viewState;
  const { transcriptRef } = viewport;
  const { sidecar } = transcript;

  const modalOpen =
    definition !== null ||
    playerSettingsOpen ||
    (!!attempt && availableRecall === attempt) ||
    moment !== undefined ||
    finding;
  useLayoutEffect(() => {
    if (modalOpen && transcriptRef.current)
      return suspendDistantTranscriptRows(transcriptRef.current);
  }, [modalOpen, sidecar]);
}

interface PlayerTranslationViewportOptions {
  transcript: Pick<ReturnType<typeof usePlayerTranscript>, "showTranslations">;
  translation: Pick<
    ReturnType<typeof usePlayerTranslations>,
    "translationTarget" | "ensureTranslation"
  >;
  viewState: Pick<ReturnType<typeof usePlayerControls>, "activeIndex">;
  studyActions: Pick<
    ReturnType<typeof usePlayerStudyActions>,
    "transcriptGroups"
  >;
  viewport: Pick<
    ReturnType<typeof usePlayerViewport>,
    "transcriptRef" | "groupElsRef"
  >;
}

export function usePlayerTranslationViewport({
  transcript,
  translation,
  viewState,
  studyActions,
  viewport,
}: PlayerTranslationViewportOptions) {
  const { showTranslations } = transcript;
  const { translationTarget, ensureTranslation } = translation;
  const { activeIndex } = viewState;
  const { transcriptGroups } = studyActions;
  const { transcriptRef, groupElsRef } = viewport;

  useVisibleTranslations({
    showTranslations,
    translationTarget,
    activeIndex,
    transcriptGroups,
    ensureTranslation,
    transcriptRef,
    groupElsRef,
  });
}
