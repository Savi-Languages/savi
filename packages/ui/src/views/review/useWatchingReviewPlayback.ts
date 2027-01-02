import type { RefObject } from "react";
import type { WatchingEpisodeSet } from "./useWatchingReviewSession";
import { frontAudioEnabled } from "../../lib/reviewCard";
import { setPlaybackBoundary } from "../../lib/playbackBoundary";
import { episodeSpeech } from "./episodeSpeech";
import { hasReviewTiming } from "../../lib/spotifySource";
import { speak, speechAvailable, stopSpeaking } from "../../lib/speech";
import {
  createPlaybackAudio,
  disposePlaybackAudio,
} from "../../lib/playbackElement";
import { useLayoutEffect, useRef } from "react";
import { reviewAudio, type WatchReviewItem } from "../../lib/watchReview";
export type WatchingAudioState = "idle" | "loading" | "playing" | "paused";
export type EpisodeAudio = ReturnType<typeof useWatchingReviewPlayback>;

export function useWatchingReviewPlayback({
  item,
  session,
  revealed,
  audioState,
  audioMessage,
  speaking,
  playGeneration,
  setAudioState,
  setAudioMessage,
  player,
  alive,
  audioRevoke,
}: {
  item: WatchReviewItem | undefined;
  session: WatchingEpisodeSet | null;
  revealed: boolean;
  audioState: WatchingAudioState;
  audioMessage: string;
  speaking: RefObject<boolean>;
  playGeneration: RefObject<number>;
  setAudioState(state: WatchingAudioState): void;
  setAudioMessage(message: string): void;
  player: RefObject<HTMLAudioElement | null>;
  alive: RefObject<boolean>;
  audioRevoke: RefObject<(() => void) | undefined>;
}) {
  const wordActive = useRef(false);
  const available = !!item && (hasReviewTiming(item) || speechAvailable());
  function playWord(text: string) {
    if (!item || !text.trim()) return;
    const version = ++playGeneration.current;
    disposePlaybackAudio(player.current);
    player.current = null;
    audioRevoke.current?.();
    audioRevoke.current = undefined;
    if (speaking.current) stopSpeaking();
    speaking.current = true;
    wordActive.current = true;
    setAudioState("idle");
    setAudioMessage("");
    let started = false;
    speak(text, item.lang, {
      onStart() {
        started = true;
      },
      onDone() {
        if (!alive.current || version !== playGeneration.current) return;
        speaking.current = false;
        wordActive.current = false;
        if (!started) setAudioMessage("Word pronunciation unavailable.");
      },
    });
  }
  useLayoutEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (
        !item ||
        !session ||
        event.defaultPrevented ||
        document.querySelector("dialog[open]") ||
        event.repeat ||
        event.isComposing ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        event.key.toLowerCase() !== "s"
      )
        return;
      const target = event.target;
      if (
        target instanceof Element &&
        target.closest(
          'input, textarea, select, [role="textbox"], ' +
            '[contenteditable]:not([contenteditable="false"])',
        )
      )
        return;
      event.preventDefault();
      void play(true);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [item, session, audioState, revealed, available]);
  async function play(restart = false, afterReveal = false) {
    if (
      !item ||
      !available ||
      (!revealed &&
        !afterReveal &&
        item.learningKind !== "listening" &&
        !frontAudioEnabled()) ||
      (audioState === "loading" && !restart)
    )
      return;
    if (speaking.current) {
      playGeneration.current++;
      speaking.current = false;
      stopSpeaking();
      setAudioState("idle");
      setAudioMessage("");
      const wasWord = wordActive.current;
      wordActive.current = false;
      if (!restart && !wasWord) return;
    }
    if (audioState === "playing" && !restart) {
      player.current?.pause();
      return;
    }
    if (!restart && audioState === "paused" && player.current) {
      const generation = playGeneration.current;
      setAudioState("loading");
      try {
        await player.current.play();
      } catch {
        if (alive.current && generation === playGeneration.current) {
          setAudioState("idle");
          setAudioMessage("Audio could not play. Try again.");
        }
      }
      return;
    }
    const generation = ++playGeneration.current;
    const fallback = async () => {
      if (
        !alive.current ||
        generation !== playGeneration.current ||
        speaking.current
      )
        return;
      if (!speechAvailable() || !(item.lineText.trim() || item.focus.trim())) {
        setAudioState("idle");
        setAudioMessage("This line has no saved audio or available voice.");
        return;
      }
      const version = ++playGeneration.current;
      const valid = () => alive.current && version === playGeneration.current;
      disposePlaybackAudio(player.current);
      player.current = null;
      audioRevoke.current?.();
      audioRevoke.current = undefined;
      const spoken = await episodeSpeech(item);
      if (!valid()) return;
      speaking.current = true;
      wordActive.current = false;
      let started = false;
      speak(spoken, item.lang, {
        onStart() {
          if (!valid()) return;
          started = true;
          setAudioState("playing");
          setAudioMessage("Device voice");
        },
        onDone() {
          if (!valid()) return;
          speaking.current = false;
          setAudioState("idle");
          setAudioMessage(
            started ? "" : "This line has no saved audio or available voice.",
          );
        },
      });
    };
    if (restart) player.current?.pause();
    setAudioMessage("");
    setAudioState("loading");
    try {
      if (!hasReviewTiming(item)) return fallback();
      const clip = await reviewAudio(item);
      if (!alive.current || generation !== playGeneration.current) {
        clip?.revoke?.();
        return;
      }
      if (!clip) return fallback();
      disposePlaybackAudio(player.current);
      audioRevoke.current?.();
      audioRevoke.current = clip.revoke;
      const audio = createPlaybackAudio(clip.url, {
        startMs: clip.startMs,
        endMs: clip.endMs,
      });
      player.current = audio;
      const active = () =>
        alive.current && generation === playGeneration.current;
      audio.addEventListener("playing", () => {
        if (active()) setAudioState("playing");
      });
      audio.addEventListener("pause", () => {
        if (active())
          setAudioState(
            audio.currentTime >= clip.endMs / 1000 || audio.ended
              ? "idle"
              : "paused",
          );
      });
      audio.addEventListener("ended", () => {
        if (active()) setAudioState("idle");
      });
      audio.addEventListener(
        "loadedmetadata",
        () => {
          if (!alive.current || generation !== playGeneration.current) return;
          setPlaybackBoundary(audio, clip.endMs);
          audio.currentTime = clip.startMs / 1000;
          void audio.play().catch(() => {
            if (!active()) return;
            fallback();
          });
        },
        { once: true },
      );
      audio.addEventListener("timeupdate", () => {
        if (audio.currentTime >= clip.endMs / 1000) audio.pause();
      });
      audio.addEventListener("error", () => {
        if (!active()) return;
        fallback();
      });
      audio.load();
    } catch {
      if (!alive.current || generation !== playGeneration.current) return;
      fallback();
    }
  }
  return { play, playWord, audioState, audioMessage, speaking, available };
}
