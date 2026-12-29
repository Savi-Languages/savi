import { episodeKey } from "../../lib/driveLibrary";
import { startRecall } from "../../lib/episodeRecall";
import { resolveSidecar } from "../../lib/audioSource";
import {
  captionDialoguePositions,
  isSpokenCaption,
} from "../../lib/captionDialogue";
import {
  createSkipTarget,
  useCondensedPlayback,
} from "../../lib/condensedPlayback";
import { showKeyOf, showOf } from "../../lib/episodeDisplay";
import { drainSoon, positions, queue } from "../../lib/instances";
import { matchesLanguage, transcriptLanguage } from "../../lib/languageTag";
import { learnerKey, observe } from "../../lib/localEvidence";
import { ownsNativeHeard } from "../../lib/playbackElement";
import { PlaybackTracker } from "../../lib/playbackTracker";
import { prepareEpisodeVocabulary } from "../../lib/reviewPreparation";
import { toSaviError } from "../../lib/saviError";
import { youtubeThumbnail } from "../../lib/showTile";
import type { TargetWord } from "../../lib/targets";
import type { Sidecar, SidecarLine } from "../../lib/types";
import { episodeAssetKey } from "../../lib/useEpisodeAudio";
import { usePoster } from "../../lib/usePoster";
import { passageWords } from "../../lib/vocabularyEvidence";
import type { useStreamState } from "./playerAudioSource";
import type { usePlayerElement } from "./playerElementState";
import type { usePlayerEngagement } from "./playerEngagement";
import type { usePlayerControls } from "./playerViewState";
import type { PlayerViewProps } from "./playerViewTypes";
import { useDisplayPreferences } from "./useDisplayPreferences";
import { sidecarDurationFloor } from "./usePlaybackClock";
import { useTranscriptViewport } from "./useTranscriptViewport";
import { useEffect, useMemo, useRef, useState } from "react";

interface PlayerTranscriptOptions {
  accountId: PlayerViewProps["accountId"];
  episode: PlayerViewProps["episode"];
}

export function usePlayerTranscript({
  accountId,
  episode,
}: PlayerTranscriptOptions) {
  const [targetWords, setTargetWords] = useState<TargetWord[]>([]);
  const display = useDisplayPreferences();
  const { highlightTargets, furigana, wordColor, showTranslations } = display;
  const targetLemmas = useMemo(
    () =>
      new Set(highlightTargets ? targetWords.map((word) => word.lemma) : []),
    [highlightTargets, targetWords],
  );
  const sidecarKey = JSON.stringify([
    accountId,
    episodeAssetKey(episode, "sidecar"),
  ]);
  const [loadedSidecar, setSidecar] = useState<{
    key: string;
    value: Sidecar;
  } | null>(null);
  const sidecar =
    loadedSidecar?.key === sidecarKey ? loadedSidecar.value : null;
  const episodeLang = transcriptLanguage(sidecar?.lang, episode.lang);
  const dialogue = useMemo(
    () => sidecar && captionDialoguePositions(sidecar.lines, episodeLang),
    [sidecar, episodeLang],
  );
  const spokenLines = useMemo(
    () => sidecar?.lines.filter((_, i) => dialogue?.[i] === i) ?? [],
    [sidecar, dialogue],
  );
  const transportLines = useMemo(
    () => (spokenLines.length ? spokenLines : (sidecar?.lines ?? [])),
    [spokenLines, sidecar],
  );
  const skipSilence = useMemo(
    () => createSkipTarget(spokenLines),
    [spokenLines],
  );
  const skipSilenceRef = useRef(skipSilence);
  skipSilenceRef.current = skipSilence;

  const driveHint = useRef<{
    key: string;
    floorMs: number;
    settled: boolean;
  } | null>(null);
  return {
    setTargetWords,
    display,
    furigana,
    wordColor,
    showTranslations,
    targetLemmas,
    sidecarKey,
    setSidecar,
    sidecar,
    episodeLang,
    dialogue,
    spokenLines,
    transportLines,
    skipSilenceRef,
    driveHint,
  };
}

interface EpisodeArtworkOptions {
  episode: PlayerViewProps["episode"];
  showKey: PlayerViewProps["showKey"];
}

export function useEpisodeArtwork({ episode, showKey }: EpisodeArtworkOptions) {
  const showLabel = showOf(episode);
  const posterKey =
    episode.showId?.trim() || showKey || showKeyOf(episode) || showLabel || "";
  const episodeThumb = youtubeThumbnail(episode.captureId);
  const showArt = usePoster(posterKey, showLabel ?? "", episodeThumb === null);
  const artworkUrl =
    episodeThumb ?? showArt?.posterUrl ?? showArt?.backdropUrl ?? undefined;
  return { showLabel, episodeThumb, showArt, artworkUrl };
}

interface PlayerViewportOptions {
  viewState: Pick<ReturnType<typeof usePlayerControls>, "activeIndex">;
  minimized: boolean;
}

export function usePlayerViewport({
  viewState,
  minimized,
}: PlayerViewportOptions) {
  const { activeIndex } = viewState;

  const linesRef = useRef<SidecarLine[]>([]);
  // Play-time condensation toggle; read through a ref so the sample loop
  // stays a stable callback (same idiom as the engagement clock's optsRef).
  const condensed = useCondensedPlayback();
  const condensedRef = useRef(condensed.enabled);
  condensedRef.current = condensed.enabled;
  const {
    registerGroup,
    groupElsRef,
    transcriptRef,
    scrollToLine,
    markUserScroll,
  } = useTranscriptViewport(activeIndex, minimized);
  return {
    linesRef,
    condensed,
    condensedRef,
    registerGroup,
    groupElsRef,
    transcriptRef,
    scrollToLine,
    markUserScroll,
  };
}

interface LoadPlayerTranscriptOptions {
  viewState: Pick<
    ReturnType<typeof usePlayerControls>,
    "setError" | "reloadNonce" | "offerRecall"
  >;
  transcript: Pick<
    ReturnType<typeof usePlayerTranscript>,
    "driveHint" | "setSidecar" | "sidecarKey"
  >;
  element: Pick<ReturnType<typeof usePlayerElement>, "audioRef">;
  stream: Pick<ReturnType<typeof useStreamState>, "streamRef">;
  applyHeldSeek: (audio: HTMLAudioElement) => void;
  episode: PlayerViewProps["episode"];
  viewport: Pick<ReturnType<typeof usePlayerViewport>, "linesRef">;
  activity: Pick<
    ReturnType<typeof usePlayerEngagement>,
    "trackerRef" | "speechRef"
  >;
}

export function useLoadPlayerTranscript({
  viewState,
  transcript,
  element,
  stream,
  applyHeldSeek,
  episode,
  viewport,
  activity,
}: LoadPlayerTranscriptOptions) {
  const { setError, reloadNonce, offerRecall } = viewState;
  const { driveHint, setSidecar, sidecarKey } = transcript;
  const { audioRef } = element;
  const { streamRef } = stream;
  const { linesRef } = viewport;
  const { trackerRef, speechRef } = activity;

  // ── Sidecar + playback tracker ─────────────────────────────────────────
  useEffect(() => {
    let cancelled = false;
    setError(null);
    const settleDriveHint = (hint: NonNullable<typeof driveHint.current>) => {
      hint.settled = true;
      const audio = audioRef.current;
      if (!cancelled && audio && streamRef.current?.usesDurationHint()) {
        applyHeldSeek(audio);
      }
    };
    resolveSidecar(episode)
      .then(async (s) => {
        if (cancelled) return;
        linesRef.current = s.lines;
        const seen =
          !!positions.loadLocal(episodeKey(episode), episode.id) ||
          !!audioRef.current?.played?.length;
        void startRecall(episode, s, seen)
          .then((session) => {
            if (cancelled || !session) return;
            offerRecall({ session, source: s });
            void session.sync().catch(() => {
              /* Offline copy remains. */
            });
          })
          .catch(() => {
            /* Storage is optional for playback. */
          });
        void prepareEpisodeVocabulary(episode, s).catch(() => {
          /* Durable retry occurs on next open; playback must not wait. */
        });
        const profile = learnerKey();
        const lang = transcriptLanguage(s.lang, episode.lang) ?? "und";
        trackerRef.current = new PlaybackTracker(s.lines, (lineIndex, atMs) => {
          const line = s.lines[lineIndex];
          if (!isSpokenCaption(line.text, lang)) return;
          speechRef.current.addLine(line);
          if (profile && matchesLanguage(lang, "ja")) {
            observe(
              profile,
              passageWords(line.text),
              "listening",
              "exposure",
              Date.now(),
              "",
              episode,
            );
          }
          if (ownsNativeHeard(audioRef.current) && episode.source !== "daemon")
            return;
          // Local episode → daemon tokenizes from its sidecar. Drive episode →
          // no daemon here, so send the line TEXT to the cloud to tokenize.
          const enqueued =
            episode.source === "daemon"
              ? queue.enqueue("heard", {
                  episodeId: episode.id,
                  lineId: line.index,
                  mediaTimeMs: Math.round(atMs),
                })
              : queue.enqueue("heardText", {
                  lang,
                  text: line.text,
                  source: `episode:${episode.id}:line:${line.index}`,
                  // WALL CLOCK, not `atMs`. `atMs` is the playback position —
                  // correct for `mediaTimeMs` above, catastrophic here: an
                  // encounter stamped 1.7 s after the epoch makes the next real
                  // one look 56 years later, which drives retrievability to 0,
                  // the FSRS stability increase to enormous, and marks the word
                  // permanently Known. That is what put `usar` and `pañuelo` in
                  // the known list having been met a handful of times.
                  occurredAtMs: Date.now(),
                });
          void enqueued.then(drainSoon);
        });
        setSidecar({ key: sidecarKey, value: s });
        if (episode.source === "drive") {
          const floorMs = sidecarDurationFloor(s.lines);
          const hint = { key: sidecarKey, floorMs, settled: false };
          driveHint.current = hint;
          await streamRef.current?.extendDurationHint(floorMs);
          settleDriveHint(hint);
        }
      })
      .catch((e: unknown) => {
        if (cancelled) return;
        if (episode.source === "drive") {
          const hint = { key: sidecarKey, floorMs: 0, settled: false };
          driveHint.current = hint;
          settleDriveHint(hint);
        }
        setError(
          toSaviError(e, { component: "ui.playerView", code: "save_failed" }),
        );
      });
    return () => {
      cancelled = true;
      // Credit the in-progress line before leaving the player.
      trackerRef.current?.flush();
      trackerRef.current = null;
    };
  }, [sidecarKey, reloadNonce]);
}
