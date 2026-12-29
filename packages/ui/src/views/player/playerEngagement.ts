import { markEpisodeOpen } from "../../lib/openEpisodes";
import { hasNativeListeningTime } from "../../lib/playbackElement";
import { PlaybackTracker } from "../../lib/playbackTracker";
import { holdSelfAudio } from "../../lib/selfAudio";
import { SpeechAccumulator } from "@savi/shared/speech-stats";
import { useEngagementClock } from "../../lib/useEngagementClock";
import type { usePlayerElement } from "./playerElementState";
import type { usePlayerTranscript } from "./playerTranscript";
import type { PlayerViewProps } from "./playerViewTypes";
import { useEffect, useRef } from "react";

interface PlayerEngagementOptions {
  episode: PlayerViewProps["episode"];
  preview: boolean;
  minimized: boolean;
  element: Pick<
    ReturnType<typeof usePlayerElement>,
    "audioBlocked" | "appLang" | "audioRef"
  >;
  transcript: Pick<ReturnType<typeof usePlayerTranscript>, "episodeLang">;
}

export function usePlayerEngagement({
  episode,
  preview,
  minimized,
  element,
  transcript,
}: PlayerEngagementOptions) {
  const { audioBlocked, appLang, audioRef } = element;
  const { episodeLang } = transcript;

  // This player IS Savi making noise, so ambient capture must not transcribe
  // it back in as ambient exposure — it is already counted as `relisten`.
  // Bracketed by the element's own play/pause/ended, and released on unmount
  // for the navigate-away-mid-playback case.
  const audibleRef = useRef<(() => void) | null>(null);
  const holdAudible = (): void => {
    audibleRef.current ??= holdSelfAudio();
  };
  const releaseAudible = (): void => {
    audibleRef.current?.();
    audibleRef.current = null;
  };
  useEffect(() => releaseAudible, []);
  // Hold the audio-sync reclaim off while this episode is on screen: the
  // upload loop's verified-delete otherwise removes the local files UNDER the
  // open player (sidecar refetch 404s, "0 lines · 0:00", play errors). The
  // next sync cycle after navigating away reclaims the space as usual.
  useEffect(() => markEpisodeOpen(episode.id), [episode.id]);
  // Speech played since the last engagement flush (SV-30 measured WPM). Fed
  // by the same tracker callback that emits heard-encounters, so "speech the
  // user heard" means the same thing in both streams.
  const speechRef = useRef(new SpeechAccumulator());
  // Backgrounding audio is still relistening — unlike video, nothing is
  // lost by not looking at it — so foreground and background agree.
  const engagement = useEngagementClock({
    enabled: !preview && !audioBlocked && !hasNativeListeningTime(),
    kind: "relisten",
    backgroundKind: "relisten",
    lang: episodeLang ?? appLang,
    source: `relisten:${episode.id}`,
    speechStats: () => speechRef.current.drain(),
    // Condensed audio has no translation aid — the transcript annotations are
    // readings/colors, not glosses — so the environment is honestly "bare".
    glossMode: "bare",
    playing: () => {
      const a = audioRef.current;
      return a !== null && !a.paused && !a.ended && a.readyState >= 2;
    },
    // Sitting on a loaded-but-unstarted episode, or on one that has finished,
    // is not relistening — even with the tab focused and the mouse moving.
    everPlayed: () => !minimized && (audioRef.current?.played.length ?? 0) > 0,
    ended: () => audioRef.current?.ended ?? false,
    // The witness for a screen-off phone, whose timers and timeupdate can sit
    // tens of seconds apart while the audio plays on (SV-59).
    mediaTimeMs: () => {
      const a = audioRef.current;
      return a ? a.currentTime * 1000 : undefined;
    },
    playbackRate: () => audioRef.current?.playbackRate ?? 1,
    // A buffering stall is still "meant to be playing": keep the gap anchor.
    mediaActive: () => {
      const a = audioRef.current;
      return a !== null && !a.paused && !a.ended;
    },
  });
  const trackerRef = useRef<PlaybackTracker | null>(null);
  return { holdAudible, releaseAudible, speechRef, engagement, trackerRef };
}
