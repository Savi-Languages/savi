import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { holdSelfAudio } from "../../lib/selfAudio";
import { SentencePreview } from "../../lib/sentencePreview";

export type OriginalLine = {
  player: RefObject<HTMLAudioElement | null>;
  startMs: number;
  endMs: number;
};

// Reuse the resolved recording. Never synthesize a missing original.
export function useOriginalLine(
  source: OriginalLine | null | undefined,
  fail: (message: string) => void,
) {
  const [playing, setPlaying] = useState(false);
  const active = useRef<() => void>(undefined);
  const player = source?.player;
  const start = source?.startMs;
  const end = source?.endMs;
  const available =
    !!player &&
    start !== undefined &&
    Number.isFinite(start) &&
    start >= 0 &&
    end !== undefined &&
    Number.isFinite(end) &&
    end > start;
  const stop = () => active.current?.();
  useLayoutEffect(() => () => active.current?.(), [player, start, end]);

  async function play() {
    stop();
    if (!available || !player.current) return;
    const audio = player.current;
    if (Number.isFinite(audio.duration) && start >= audio.duration * 1000) {
      fail("This line is missing from the original recording.");
      return;
    }
    const preview = new SentencePreview(audio);
    const release = holdSelfAudio();
    function finish() {
      if (active.current !== finish) return;
      active.current = undefined;
      audio.removeEventListener("timeupdate", tick);
      audio.removeEventListener("pause", paused);
      audio.removeEventListener("ended", finish);
      audio.removeEventListener("error", failed);
      preview.cancel();
      audio.pause();
      release();
      setPlaying(false);
    }
    function tick() {
      preview.tick(true);
      if (!preview.isActive()) finish();
    }
    function paused() {
      if (audio.paused) finish();
    }
    function failed() {
      if (active.current !== finish) return;
      finish();
      fail("Couldn’t play the original. Try again or practice without it.");
    }
    active.current = finish;
    audio.addEventListener("timeupdate", tick);
    audio.addEventListener("pause", paused);
    audio.addEventListener("ended", finish);
    audio.addEventListener("error", failed);
    setPlaying(true);
    try {
      await preview.play(start, end);
    } catch {
      failed();
    }
  }
  return { available, playing, play, stop };
}
