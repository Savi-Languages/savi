// Keeping a growing transcript in view (SV-10).
//
// SceneTranscript originally had no auto-scroll at all, on the reasoning that
// the learner may be re-reading a line above while the next one lands. That
// reasoning is right and this does not overturn it — it just stops applying it
// to the learner who is NOT scrolled up, who instead watched the scene answer
// somewhere off the bottom of the screen.
//
// So: follow the bottom only while the reader is already there. Scrolling up
// is what says "I am reading something"; returning to the bottom is what says
// "I am done". Nothing here ever moves the viewport of a reader who moved it
// themselves, which is the whole difference between helpful and hostile.

import { useEffect, useLayoutEffect, useRef } from "react";

/** The part of an element this module reads. Structural so the decision can be
 *  tested in Node, which has no layout. */
export interface ScrollBox {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
}

/** How far from the bottom still counts as "at the bottom".
 *
 *  Not zero: fractional device pixels, a half-rendered last line and rounding
 *  in `scrollHeight` all leave a reader who is visibly at the bottom a pixel
 *  or two short of it, and a strict test would then quietly stop following. */
export const STICK_THRESHOLD_PX = 64;

export function isNearBottom(
  box: ScrollBox,
  threshold = STICK_THRESHOLD_PX,
): boolean {
  return box.scrollHeight - box.scrollTop - box.clientHeight <= threshold;
}

/**
 * Follow the bottom of a scroll container as content lands.
 *
 * Attach the returned ref to the scrolling element and pass something that
 * changes per beat (a count is ideal). The decision to follow is taken from
 * where the reader was BEFORE the new content arrived, which is why the
 * position is captured on scroll rather than measured after the fact — once
 * the element has grown, "were they at the bottom?" is no longer answerable.
 */
export function useStickToBottom<T extends HTMLElement>(signal: unknown) {
  const ref = useRef<T | null>(null);
  // Starts true: a fresh transcript is at its bottom by definition, and the
  // first beat must not have to wait for a scroll event that never comes.
  const following = useRef(true);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const onScroll = () => {
      following.current = isNearBottom(el);
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => el.removeEventListener("scroll", onScroll);
  }, []);

  // Layout effect, not effect: this runs after the DOM has the new beat but
  // before the browser paints, so the transcript never visibly jumps.
  useLayoutEffect(() => {
    const el = ref.current;
    if (el && following.current) el.scrollTop = el.scrollHeight;
  }, [signal]);

  return ref;
}
