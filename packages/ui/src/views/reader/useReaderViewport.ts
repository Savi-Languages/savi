import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import type { ReadingDocument, ReadingProgress } from "../../lib/reading";
import type { ReadingPlayback, ReadingPlayer } from "../../lib/readingPlayer";
import { scrollToPlaybackLine } from "../../lib/scrollToPlaybackLine";
import type { ChangeProgress, ReaderRun } from "./readerActions";

export const READER_PAGE_SIZE = 24;
const PAGE_SIZE = READER_PAGE_SIZE;

export function useReaderViewport({
  doc,
  initialLocation,
  fontSize,
  hidden,
  currentPassage,
  playback,
  controller,
  progress,
  scrollCheckpoint,
  changeProgress,
  run,
}: {
  doc: ReadingDocument;
  initialLocation: number;
  fontSize: number;
  hidden?: boolean;
  currentPassage: number;
  playback: ReadingPlayback;
  controller: RefObject<ReadingPlayer | null>;
  progress: RefObject<ReadingProgress>;
  scrollCheckpoint: RefObject<(() => void) | null>;
  changeProgress: ChangeProgress;
  run: ReaderRun;
}) {
  // Playback can move the visible passage without changing saved progress.
  const [location, setLocation] = useState(initialLocation);
  const [range, setRange] = useState({
      start: Math.max(
        0,
        Math.floor(initialLocation / PAGE_SIZE) * PAGE_SIZE - PAGE_SIZE,
      ),
      end: Math.min(
        doc.sentences.length,
        Math.floor(initialLocation / PAGE_SIZE) * PAGE_SIZE + PAGE_SIZE * 2,
      ),
    }),
    [follow, setFollow] = useState(true);
  const scroll = useRef<HTMLDivElement>(null);
  const prependAnchor = useRef<{ index: number; top: number } | null>(null);
  const loadMore = useRef<HTMLButtonElement>(null);
  const jumpTo = useRef<number | null>(initialLocation);
  const restoringPosition = useRef(false);

  function restoreJump(index: number, behavior?: ScrollBehavior) {
    const root = scroll.current;
    const row = root?.querySelector(`[data-sentence="${index}"]`);
    if (!row || !root) return;
    if (index === 0) root.scrollTop = 0;
    else {
      const viewport = root.getBoundingClientRect();
      const passage = row.getBoundingClientRect();
      if (passage.top < viewport.top || passage.bottom > viewport.bottom)
        row.scrollIntoView({ block: "start", behavior });
    }
    jumpTo.current = null;
  }

  function jump(index: number, seek = false, persist = true) {
    const n = Math.max(0, Math.min(index, doc.sentences.length - 1));
    // Navigation and audio following already have an explicit destination.
    // Only a later manual scroll should replace the saved reading position.
    restoringPosition.current = true;
    if (persist && !seek) {
      const state = controller.current?.snapshot();
      if (state?.playing || state?.waiting) setFollow(false);
    }
    jumpTo.current = n;
    setLocation(n);
    setRange((current) =>
      n >= current.start && n < current.end
        ? current
        : {
            start: Math.max(0, n - PAGE_SIZE),
            end: Math.min(doc.sentences.length, n + PAGE_SIZE * 2),
          },
    );
    if (persist) changeProgress({ sentence: n });
    const startMs = doc.sentences[n].startMs;
    if (seek && startMs !== undefined)
      void run(async () => controller.current?.seekToAudio(startMs));
    requestAnimationFrame(() => restoreJump(n, "instant"));
  }
  useLayoutEffect(() => {
    const anchor = prependAnchor.current;
    if (anchor && scroll.current) {
      const row = scroll.current.querySelector(
        `[data-sentence="${anchor.index}"]`,
      );
      if (row)
        scroll.current.scrollTop +=
          row.getBoundingClientRect().top - anchor.top;
      prependAnchor.current = null;
    }
    if (jumpTo.current !== null) restoreJump(jumpTo.current);
  }, [range]);

  useEffect(() => {
    if (
      hidden ||
      !follow ||
      currentPassage < 0 ||
      (!playback.playing && !playback.waiting)
    )
      return;
    restoringPosition.current = true;
    const index = currentPassage;
    setLocation(index);
    if (index < range.start || index >= range.end) {
      jumpTo.current = index;
      setRange({
        start: Math.max(0, index - PAGE_SIZE),
        end: Math.min(doc.sentences.length, index + PAGE_SIZE * 2),
      });
    } else
      scrollToPlaybackLine(
        scroll.current?.querySelector(`[data-sentence="${index}"]`),
      );
  }, [currentPassage, playback.playing, playback.waiting, follow]);
  useEffect(() => {
    if (!scroll.current || !loadMore.current) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting))
          setRange((current) => ({
            ...current,
            end: Math.min(doc.sentences.length, current.end + PAGE_SIZE),
          }));
      },
      { root: scroll.current, rootMargin: "400px" },
    );
    observer.observe(loadMore.current);
    return () => observer.disconnect();
  }, [range.end, doc.sentences.length]);
  useEffect(() => {
    const root = scroll.current;
    if (!root) return;
    let timer: ReturnType<typeof setTimeout>;
    let dirty = false;
    // Only a gesture that actually scrolls the transcript suspends follow.
    let scrollIntentUntil = 0;
    const checkpoint = () => {
      if (!dirty || restoringPosition.current) return;
      dirty = false;
      const top = root.getBoundingClientRect().top;
      const visible = Array.from(
        root.querySelectorAll<HTMLElement>("[data-sentence]"),
      ).find((el) => el.getBoundingClientRect().bottom > top + 40);
      if (!visible) return;
      const index = Number(visible.dataset.sentence);
      if (index !== progress.current.sentence)
        changeProgress({ sentence: index });
      setLocation(index);
    };
    scrollCheckpoint.current = checkpoint;
    const update = () => {
      if (restoringPosition.current) return;
      if (performance.now() < scrollIntentUntil) {
        const state = controller.current?.snapshot();
        if (state?.playing || state?.waiting) setFollow(false);
      }
      dirty = true;
      clearTimeout(timer);
      timer = setTimeout(checkpoint, 250);
    };
    root.addEventListener("scroll", update, { passive: true });
    const userScroll = (event: Event) => {
      if (event.type === "pointerdown") {
        const pointer = event as PointerEvent;
        if (
          pointer.pointerType !== "mouse" ||
          pointer.target !== root ||
          pointer.offsetX < root.clientWidth
        )
          return;
      }
      if (
        event instanceof KeyboardEvent &&
        !["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End"].includes(
          event.key,
        )
      )
        return;
      if (event instanceof WheelEvent && (!event.deltaY || event.ctrlKey))
        return;
      if ("touches" in event && (event as TouchEvent).touches.length !== 1)
        return;
      restoringPosition.current = false;
      scrollIntentUntil = performance.now() + 350;
    };
    const inputs = ["pointerdown", "wheel", "touchmove", "keydown"] as const;
    for (const event of inputs)
      root.addEventListener(event, userScroll, { passive: true });
    return () => {
      checkpoint();
      scrollCheckpoint.current = null;
      clearTimeout(timer);
      root.removeEventListener("scroll", update);
      for (const event of inputs) root.removeEventListener(event, userScroll);
    };
  }, [doc.id]);
  // A saved listening size may differ from the reading size. Keep the line
  // in place when pausing or browsing away from the currently spoken passage.
  useLayoutEffect(() => {
    const root = scroll.current;
    if (!root) return;
    const top = root.getBoundingClientRect().top;
    const anchor = Array.from(
      root.querySelectorAll<HTMLElement>("[data-sentence]"),
    ).find((row) => row.getBoundingClientRect().bottom > top + 40);
    const before = anchor?.getBoundingClientRect().top;
    root.style.setProperty("--reading-font", fontSize + "px");
    if (anchor && before !== undefined)
      root.scrollTop += anchor.getBoundingClientRect().top - before;
  }, [fontSize]);

  const loadEarlier = () => {
    const row = scroll.current?.querySelector(
      `[data-sentence="${range.start}"]`,
    );
    if (row)
      prependAnchor.current = {
        index: range.start,
        top: row.getBoundingClientRect().top,
      };
    setRange((current) => ({
      ...current,
      start: Math.max(0, current.start - PAGE_SIZE),
    }));
  };
  const loadLater = () =>
    setRange((current) => ({
      ...current,
      end: Math.min(doc.sentences.length, current.end + PAGE_SIZE),
    }));
  const seekWord = useCallback((timeMs: number, passage?: number) => {
    setFollow(true);
    void run(async () => {
      if (passage === undefined) await controller.current?.playFromTime(timeMs);
      else await controller.current?.playFromSentence(passage);
    });
  }, []);
  const followingAudio =
    follow && currentPassage >= 0 && (playback.playing || playback.waiting);

  return {
    location,
    setLocation,
    range,
    follow,
    setFollow,
    scroll,
    loadMore,
    loadEarlier,
    loadLater,
    jump,
    seekWord,
    followingAudio,
  };
}
export type ReaderViewport = ReturnType<typeof useReaderViewport>;
