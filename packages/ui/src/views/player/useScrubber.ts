import { useCallback, useEffect, useRef, useState } from "react";
import { formatDuration } from "../../lib/format";
export function useScrubber(
  currentMs: number,
  limitMs: number | null,
  seekToMs: (ms: number) => void,
) {
  // The seek bar SCRUBS while a finger or the mouse button is down: it shows
  // where you are dragging, and nothing else moves it — and the audio seeks
  // once, on release. Seeking on every movement made the playhead chase the
  // finger (touching near the knob first sent it back to the start), and
  // each of those seeks abandoned and restarted the stream's loading; the
  // playing position kept rewriting the knob mid-drag.
  const [scrubMs, setScrubMs] = useState<number | null>(null);
  const targetMs = scrubMs ?? currentMs;
  const seekBarPositionMs = Math.min(targetMs, limitMs ?? targetMs);
  const scrubPointer = useRef<number | null>(null);
  const scrubMsRef = useRef<number | null>(null);
  const seekAfterScrub = useRef(seekToMs);
  seekAfterScrub.current = seekToMs;
  const finishScrub = useCallback(function finish(event: Event) {
    if (scrubPointer.current === null) return;
    if ("pointerId" in event && event.pointerId !== scrubPointer.current)
      return;
    scrubPointer.current = null;
    window.removeEventListener("pointerup", finish);
    window.removeEventListener("pointercancel", finish);
    window.removeEventListener("blur", finish);
    const target = scrubMsRef.current;
    scrubMsRef.current = null;
    setScrubMs(null);
    if (event.type === "pointerup" && target !== null)
      seekAfterScrub.current(target);
  }, []);
  const startScrub = (event: React.PointerEvent<HTMLInputElement>) => {
    if (scrubPointer.current !== null || event.button !== 0) {
      event.preventDefault();
      return;
    }
    scrubPointer.current = event.pointerId;
    scrubMsRef.current = null;
    window.addEventListener("pointerup", finishScrub);
    window.addEventListener("pointercancel", finishScrub);
    window.addEventListener("blur", finishScrub);
  };
  useEffect(
    () => () => {
      window.removeEventListener("pointerup", finishScrub);
      window.removeEventListener("pointercancel", finishScrub);
      window.removeEventListener("blur", finishScrub);
    },
    [finishScrub],
  );
  return {
    seekBarPositionMs,
    range: {
      "aria-label": "Seek",
      "aria-valuetext": formatDuration(seekBarPositionMs),
      onPointerDown: startScrub,
      onChange(e: React.ChangeEvent<HTMLInputElement>) {
        const ms = Number(e.currentTarget.value);
        if (scrubPointer.current !== null) {
          scrubMsRef.current = ms;
          setScrubMs(ms);
        } else seekToMs(ms);
      },
    },
  };
}
