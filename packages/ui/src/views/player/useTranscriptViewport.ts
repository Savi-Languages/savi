import { useCallback, useEffect, useRef } from "react";
import { scrollToPlaybackLine } from "../../lib/scrollToPlaybackLine";
import { type TranscriptGroup } from "../../lib/transcriptGrouping";
/** Pause auto-scroll for this long after the user scrubs the transcript. */
const USER_SCROLL_HOLD_MS = 3000;

export function useTranscriptViewport(activeIndex: number, minimized: boolean) {
  const lineElsRef = useRef(new Map<number, HTMLElement>());
  const groupElsRef = useRef(new Map<number, HTMLElement>());
  const transcriptRef = useRef<HTMLDivElement>(null);
  const userScrollAtRef = useRef(0);
  const scrollToLine = useCallback(
    (index: number, behavior: ScrollBehavior = "smooth") => {
      if (index < 0) return;
      const line = lineElsRef.current.get(index);
      if (behavior === "smooth") scrollToPlaybackLine(line);
      else line?.scrollIntoView({ block: "center", behavior });
    },
    [],
  );
  const registerGroup = useCallback(
    (group: TranscriptGroup, el: HTMLElement | null) => {
      if (el) groupElsRef.current.set(group.positions[0], el);
      else groupElsRef.current.delete(group.positions[0]);
      for (const position of group.positions) {
        if (el) lineElsRef.current.set(position, el);
        else lineElsRef.current.delete(position);
      }
    },
    [],
  );
  // ── Auto-scroll to the active line ─────────────────────────────────────
  useEffect(() => {
    if (minimized) return;
    if (activeIndex < 0) return;
    if (Date.now() - userScrollAtRef.current < USER_SCROLL_HOLD_MS) return;
    scrollToLine(activeIndex);
  }, [activeIndex, minimized, scrollToLine]);

  // Re-expanding from the compact player recreates the transcript rows. Jump
  // straight to the active thought after that paint rather than back to line 1.
  useEffect(() => {
    if (minimized || activeIndex < 0) return;
    const frame = requestAnimationFrame(() =>
      scrollToLine(activeIndex, "auto"),
    );
    return () => cancelAnimationFrame(frame);
  }, [minimized]);

  const markUserScroll = () => {
    userScrollAtRef.current = Date.now();
  };
  return {
    registerGroup,
    groupElsRef,
    transcriptRef,
    scrollToLine,
    markUserScroll,
  };
}
