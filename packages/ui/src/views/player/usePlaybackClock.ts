import { useCallback, useEffect, useRef } from "react";
import type { Sidecar } from "../../lib/types";
export function sidecarDurationFloor(lines: Sidecar["lines"]): number {
  const lastEndMs = lines[lines.length - 1]?.endMs ?? 0;
  if (!Number.isSafeInteger(lastEndMs) || lastEndMs <= 0) return 0;
  return lines.every(
    (line) =>
      line &&
      Number.isSafeInteger(line.endMs) &&
      line.endMs >= 0 &&
      line.endMs <= lastEndMs,
  )
    ? lastEndMs
    : 0;
}

export function useDisplayPosition() {
  // Where the bar should show while a seek is in flight. Some engines (seen on
  // a phone, over the stream) keep reporting the OLD position — 0:00 right
  // after opening — until the target's audio has arrived, and the bar
  // followed `currentTime` back there before jumping forward. Until the
  // element confirms the target (reports near it), the bar shows the target;
  // if playback instead runs on steadily from somewhere else (a refused
  // seek), the bar goes back to the truth.
  const seekShowRef = useRef<{ ms: number; farFromMs: number | null } | null>(
    null,
  );
  const showSeekTarget = (ms: number): void => {
    seekShowRef.current = { ms, farFromMs: null };
  };
  /** The position to DISPLAY for an element reading `tMs`. */
  const shownMs = (audio: HTMLAudioElement, tMs: number): number => {
    const show = seekShowRef.current;
    if (!show) return tMs;
    if (Math.abs(tMs - show.ms) < 1500) {
      seekShowRef.current = null; // landed
      return tMs;
    }
    if (!audio.seeking && !audio.paused) {
      show.farFromMs ??= tMs;
      if (tMs - show.farFromMs >= 3000) {
        seekShowRef.current = null; // clearly playing elsewhere
        return tMs;
      }
    }
    return show.ms;
  };
  return {
    showSeekTarget,
    shownMs,
    clearTarget: () => {
      seekShowRef.current = null;
    },
  };
}

export function usePlaybackClock(sample: () => void) {
  const rafRef = useRef<number | null>(null);
  const stopClock = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
  }, []);

  const startClock = useCallback(() => {
    if (rafRef.current !== null) return;
    const loop = () => {
      sample();
      rafRef.current = requestAnimationFrame(loop);
    };
    rafRef.current = requestAnimationFrame(loop);
  }, [sample]);

  // Cancel the rAF clock on unmount.
  useEffect(() => () => stopClock(), [stopClock]);
  return { startClock, stopClock };
}
