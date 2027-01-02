import { sentenceWindow } from "@savi/shared/sentence-playback";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { hasNativePlayback } from "../../lib/playbackElement";
import { playNativeEpisodeClip } from "../../lib/nativeEpisodeClip";

import { trackAnalyticsEvent } from "../../lib/analytics";
import { api, drainSoon, queue } from "../../lib/instances";
import { guardAccount } from "../../lib/accountSubject";

import { speak, stopSpeaking } from "../../lib/speech";
import {
  CLIP_MIME,
  ClipBytesCache,
  EpisodeAudioCache,
  loadClip,
  isSupported,
  playLineClip,
  type PlayingClip,
} from "../../lib/clipPlayback";
import { episodeRangeFetcher } from "../../lib/audioSource";
import type { EncounterContext } from "../../lib/types";
import { SidecarCache, type ResolvedLine } from "../../lib/encounterLine";

import { audioCacheKey, clipFailureReason } from "./CardStage";

export function useReviewAudioState(sidecars: SidecarCache) {
  const clipCache = useMemo(() => new EpisodeAudioCache(), [sidecars]);
  const clipBytes = useMemo(() => new ClipBytesCache(), [sidecars]);
  const nativeClips = hasNativePlayback();
  const clipSupported = useMemo(
    () => nativeClips || isSupported(),
    [nativeClips],
  );
  const clipRequest = useRef<AbortController | null>(null);
  /** The line text whose real audio is being fetched, so its play button can
   *  say so. Keyed by text rather than by card: the same line can back two
   *  cards, and both buttons should show it. */
  const [loadingLine, setLoadingLine] = useState<string | null>(null);
  /** So the "no MediaSource" warning is said once, not once per keypress. */
  const warnedNoMse = useRef(false);
  /** The clip currently sounding, so it can be stopped on the way out.
   *
   *  Without this nothing owned it: `playLine` started a clip and dropped the
   *  handle, so leaving the session left an element the OS still considered
   *  the current media target. */
  const playingClip = useRef<PlayingClip | null>(null);
  const [failedLine, setFailedLine] = useState<string | null>(null);
  return {
    clipCache,
    clipBytes,
    nativeClips,
    clipSupported,
    clipRequest,
    loadingLine,
    setLoadingLine,
    warnedNoMse,
    playingClip,
    failedLine,
    setFailedLine,
  };
}

export function useReviewAudio(
  lang: string,
  sidecars: SidecarCache,
  shownLine: ResolvedLine | null,
  state: ReturnType<typeof useReviewAudioState>,
) {
  const {
    clipCache,
    clipBytes,
    nativeClips,
    clipSupported,
    clipRequest,
    setLoadingLine,
    warnedNoMse,
    playingClip,
    setFailedLine,
  } = state;
  const prefetchSpan =
    shownLine && sentenceWindow(shownLine.startMs, shownLine.endMs);
  const shownClipKey =
    shownLine && prefetchSpan
      ? ClipBytesCache.key(
          audioCacheKey(shownLine),
          prefetchSpan.startMs,
          prefetchSpan.endMs,
        )
      : null;
  useEffect(() => {
    if (
      nativeClips ||
      !clipSupported ||
      !shownLine ||
      !shownClipKey ||
      !prefetchSpan
    )
      return;
    void (async () => {
      const fetchRange = episodeRangeFetcher(shownLine.episode);
      const probe = await clipCache.get(audioCacheKey(shownLine), fetchRange);
      if (!probe.meta) return; // no index: playback will fall back to speech
      clipBytes
        .get(shownClipKey, () =>
          loadClip(
            clipCache,
            audioCacheKey(shownLine),
            fetchRange,
            prefetchSpan.startMs,
            prefetchSpan.endMs,
          ),
        )
        .catch(() => {
          // A keypress sharing this preload reports the error to the user.
        });
    })();
    // `shownClipKey` identifies the clip; `shownLine` is a fresh object each
    // render and would re-fire this on every keystroke.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shownClipKey, clipSupported, clipCache, clipBytes, nativeClips]);

  // ── Playing a word or a line IS an encounter ──────────────────────────
  //
  // Hearing counts. The review encounter written on rating records that the
  // word was SHOWN; these record that it was HEARD, which for a listening-first
  // product is a different event. One per play, never deduplicated: massed
  // repetition is discounted by the scheduler (retrievability is ~1 straight
  // after the first play, so the stability gain nearly vanishes), and folding
  // it away here would destroy information the append-only log can never get
  // back.
  //
  // `source` distinguishes synthesised speech from real episode audio. The
  // events are immutable, so recording which one it was is the only way to
  // keep the option of weighting them differently later.
  const checkOwner = useMemo(() => guardAccount(api), [sidecars]);
  const recordPlay = useCallback(
    (
      text: string,
      context: EncounterContext,
      focusSurface?: string,
      delivery: "tts" | "clip" = "tts",
    ) => {
      try {
        checkOwner();
      } catch {
        return;
      }
      void queue
        .enqueue("heardText", {
          lang,
          text,
          source: `review:${delivery}`,
          occurredAtMs: Date.now(),
          encounterContext: context,
          ...(focusSurface
            ? { focusSurface, focusContext: "review_audio" as const }
            : {}),
        })
        .then(drainSoon);
    },
    [checkOwner, lang],
  );

  const cancelAudio = useCallback(() => {
    clipRequest.current?.abort();
    clipRequest.current = null;
    playingClip.current?.stop();
    playingClip.current = null;
    stopSpeaking();
    setLoadingLine(null);
    setFailedLine(null);
  }, []);

  const playWord = useCallback(
    (text: string) => {
      cancelAudio();
      speak(text, lang, {
        onStart: () => recordPlay(text, "review_audio"),
      });
    },
    [cancelAudio, lang, recordPlay],
  );

  /** Playing a LINE exposes every word in it — but only the card's own word
   *  was being attended to, so the rest are recorded as incidental.
   *
   *  Prefers the REAL audio: the actual voice, at natural speed, in the
   *  delivery the memory was formed from — which is the whole premise of the
   *  re-listen pillar, and something synthesised speech only approximates.
   *  Since 0.29.0 that costs ~67 KB rather than the whole episode.
   *
   *  Falls back to TTS rather than silence. An ambient encounter has no
   *  episode, a deleted one has no audio, an un-migrated Drive file has no
   *  index, and a runtime without MSE cannot play fragments at all — in every
   *  one of those the learner should still hear the sentence. */
  const playLine = useCallback(
    (line: ResolvedLine, focusSurface?: string) => {
      cancelAudio();
      const request = new AbortController();
      clipRequest.current = request;
      const credit = (delivery: "tts" | "clip") => {
        if (request.signal.aborted) return;
        recordPlay(line.text, "line_incidental", focusSurface, delivery);
      };
      const speakLine = () => {
        let started = false;
        speak(line.text, lang, {
          onStart: () => {
            started = true;
            credit("tts");
          },
          onDone: () => {
            if (!started && !request.signal.aborted) setFailedLine(line.text);
          },
        });
      };
      const accept = (clip: PlayingClip) => {
        if (request.signal.aborted) {
          clip.stop();
          return;
        }
        playingClip.current = clip;
        credit("clip");
      };
      if (!clipSupported) {
        // Say so ONCE per session. This was the only silent route to instant
        // synthetic speech, and silence made it indistinguishable from a clip
        // that failed — which is a different bug with a different fix.
        if (!warnedNoMse.current) {
          warnedNoMse.current = true;
          console.warn(
            "savi: no MediaSource for AAC — every line will be spoken",
            {
              mime: CLIP_MIME,
            },
          );
        }
        speakLine();
        return;
      }
      void (async () => {
        const began = Date.now();
        let indexed = began;
        setLoadingLine(line.text);
        try {
          const { startMs, endMs } = sentenceWindow(line.startMs, line.endMs);
          if (nativeClips) {
            const clip = await playNativeEpisodeClip(
              line.episode,
              startMs,
              endMs,
              () => !request.signal.aborted,
            );
            accept(clip);
            return;
          }
          const fetchRange = episodeRangeFetcher(line.episode);
          const key = audioCacheKey(line);
          const probe = await clipCache.get(key, fetchRange);
          indexed = Date.now();
          if (request.signal.aborted) return;
          // Say which of the two happened. "not fragmented" is a claim about
          // the FILE and must not be made about a request that never arrived.
          if (probe.error) throw probe.error;
          const meta = probe.meta;
          if (!meta) throw new Error("not fragmented");
          const clip = await playLineClip(
            meta,
            fetchRange,
            startMs,
            endMs,
            // Share the prefetch rather than racing it: if the warm-up for
            // this exact clip is still in flight, await THAT request instead
            // of opening a second one on the same slow link.
            // Through the index cache, so audio the migration replaced since
            // the index was read is re-probed rather than mis-sliced.
            clipBytes.get(ClipBytesCache.key(key, startMs, endMs), () =>
              loadClip(clipCache, key, fetchRange, startMs, endMs),
            ),
            request.signal,
          );
          accept(clip);
          if (request.signal.aborted) return;
          // Timing, because "it takes about five seconds" is not something the
          // code can answer from the outside: the index probe and the clip
          // fetch are separate round trips, and MediaSource setup is a third
          // cost that no network tab attributes to anything. Splitting them is
          // the difference between fixing it and guessing at it.
          const done = Date.now();
          if (done - began > 750) {
            // warn, not info: WebKit's Web Inspector hides Info by default, so
            // the one line that says WHERE the seconds went was invisible in
            // the console of the only runtime that shows the problem.
            trackAnalyticsEvent({
              event: "clip_playback_slow",
              properties: {
                source: line.episode.source,
                index_ms: indexed - began,
                play_ms: done - indexed,
                warmed: indexed - began < 50,
              },
            });
            console.warn("savi: slow clip", {
              episode: line.episode.id,
              indexMs: indexed - began,
              playMs: done - indexed,
              totalMs: done - began,
              warmed: indexed - began < 50,
            });
          }
        } catch (e) {
          if (request.signal.aborted) return;
          trackAnalyticsEvent({
            event: "clip_playback_failed",
            properties: {
              reason: clipFailureReason(e),
              // WHICH library the episode came from, not which episode: the
              // daemon/Drive split is exactly what the transport bug turned on.
              source: line.episode.source,
              index_ms: indexed - began,
            },
          });
          console.warn("savi: clip playback failed, speaking instead", {
            episode: line.episode.id,
            source: line.episode.source,
            startMs: line.startMs,
            endMs: line.endMs,
            indexMs: indexed - began,
            totalMs: Date.now() - began,
            error: e,
          });
          speakLine();
        } finally {
          if (!request.signal.aborted) setLoadingLine(null);
        }
      })();
    },
    [
      cancelAudio,
      lang,
      recordPlay,
      clipCache,
      clipBytes,
      clipSupported,
      nativeClips,
    ],
  );
  return { cancelAudio, playWord, playLine, checkOwner };
}
