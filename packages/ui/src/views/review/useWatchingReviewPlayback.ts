import { visibleGrades } from "../../lib/gradeDisplay";
import type { RefObject } from "react";
import type { WatchingEpisodeSet } from "./useWatchingReviewSession";
import { frontAudioEnabled } from "../../lib/reviewCard";
import {
  speak,
  speechAvailable,
  stopSpeaking,
  voiceStatus,
} from "../../lib/speech";
import {
  createPlaybackAudio,
  disposePlaybackAudio,
} from "../../lib/playbackElement";
import { hasReviewTiming } from "../../lib/spotifySource";
import { useLayoutEffect } from "react";
import { reviewAudio, type WatchReviewItem } from "../../lib/watchReview";
export type WatchingAudioState = "idle" | "loading" | "playing" | "paused";

export function useWatchingReviewPlayback({
  item,
  session,
  revealed,
  production,
  promptAudio,
  busyRef,
  canUndoGrade,
  undoGrade,
  gradeCard,
  reveal,
  audioState,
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
  production: boolean;
  promptAudio: RefObject<"waiting" | "played" | "skipped">;
  busyRef: RefObject<boolean>;
  canUndoGrade(): boolean;
  undoGrade(): void;
  gradeCard(grade: number): void;
  reveal(): Promise<void>;
  audioState: WatchingAudioState;
  speaking: RefObject<boolean>;
  playGeneration: RefObject<number>;
  setAudioState(state: WatchingAudioState): void;
  setAudioMessage(message: string): void;
  player: RefObject<HTMLAudioElement | null>;
  alive: RefObject<boolean>;
  audioRevoke: RefObject<(() => void) | undefined>;
}) {
  useLayoutEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (
        !session ||
        busyRef.current ||
        event.defaultPrevented ||
        document.querySelector("dialog[open]") ||
        event.repeat ||
        event.isComposing ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey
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
      const key = event.key;
      if (key === "ArrowLeft" && canUndoGrade()) {
        event.preventDefault();
        undoGrade();
        return;
      }
      if (!item) return;
      if (
        (key === " " || key === "Enter") &&
        target instanceof Element &&
        target.closest('button, a[href], [role="button"]')
      )
        return;
      if (["s", "p", "o"].includes(key.toLowerCase())) {
        event.preventDefault();
        void play(true, false, key.toLowerCase() === "p" ? "word" : "line");
      } else if (!revealed && (key === " " || key === "Enter")) {
        event.preventDefault();
        void reveal();
      } else if (revealed) {
        const grade = visibleGrades().find(
          (g) => g.key === (key === " " ? "3" : key),
        );
        if (!grade) return;
        event.preventDefault();
        gradeCard(grade.rating);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });
  async function play(
    restart = false,
    afterReveal = false,
    target: "word" | "line" = "line",
  ) {
    if (
      !item ||
      (!revealed && !afterReveal && production) ||
      (!revealed &&
        !afterReveal &&
        item.learningKind !== "listening" &&
        !frontAudioEnabled()) ||
      (!hasReviewTiming(item) && !speechAvailable()) ||
      (audioState === "loading" && !restart)
    )
      return;
    if (speaking.current) {
      playGeneration.current++;
      speaking.current = false;
      stopSpeaking();
      setAudioState("idle");
      setAudioMessage("");
      if (!restart) return;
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
    const playVoice = (text = item.lineText.trim() || item.focus.trim()) => {
      if (
        !alive.current ||
        generation !== playGeneration.current ||
        speaking.current
      )
        return;
      if (!text || !speechAvailable()) {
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
      speaking.current = true;
      let started = false;
      speak(text, item.lang, {
        onStart() {
          if (!valid()) return;
          if (promptAudio.current === "waiting") promptAudio.current = "played";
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
    // A listening check always needs the whole prompt, even with P.
    if (
      target === "word" &&
      item.learningKind !== "listening" &&
      item.focus.trim() &&
      speechAvailable() &&
      voiceStatus(item.lang) !== "missing"
    )
      return playVoice(item.focus.trim());
    try {
      const clip = await reviewAudio(item);
      if (!alive.current || generation !== playGeneration.current) {
        clip?.revoke?.();
        return;
      }
      if (!clip) return playVoice();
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
        if (!active()) return;
        if (promptAudio.current === "waiting") promptAudio.current = "played";
        setAudioState("playing");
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
          audio.currentTime = clip.startMs / 1000;
          void audio.play().catch(() => {
            if (!active()) return;
            playVoice();
          });
        },
        { once: true },
      );
      audio.addEventListener("timeupdate", () => {
        if (audio.currentTime >= clip.endMs / 1000) audio.pause();
      });
      audio.addEventListener("error", () => {
        if (!active()) return;
        playVoice();
      });
      audio.load();
    } catch {
      if (!alive.current || generation !== playGeneration.current) return;
      playVoice();
    }
  }
  return play;
}
