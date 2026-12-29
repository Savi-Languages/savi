import { useEffect } from "react";
export function blocksPlayerShortcut(
  target: EventTarget | null,
  unmodifiedKey?: string,
) {
  if (!(target instanceof Element)) return false;
  if (
    target.closest(
      '[role="dialog"], dialog, input, select, textarea, ' +
        '[contenteditable]:not([contenteditable="false"])',
    )
  )
    return true;
  if (
    (unmodifiedKey === "ArrowLeft" || unmodifiedKey === "ArrowRight") &&
    target.closest('.sleep-timer-trigger[aria-expanded="false"]')
  )
    return false;
  return Boolean(
    target.closest(".sleep-timer") ||
    (unmodifiedKey === " " && target.closest('button, [role="button"]')),
  );
}

export function usePlayerShortcuts({
  minimized,
  covered,
  goPrev,
  goNext,
  togglePlay,
}: {
  minimized: boolean;
  covered: boolean;
  goPrev(): void;
  goNext(): void;
  togglePlay(): void;
}) {
  useEffect(() => {
    if (minimized || covered) return;
    const onKey = (e: KeyboardEvent) => {
      const unmodifiedKey =
        e.altKey || e.ctrlKey || e.metaKey || e.shiftKey ? undefined : e.key;
      if (e.defaultPrevented || blocksPlayerShortcut(e.target, unmodifiedKey))
        return;
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        goPrev();
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        goNext();
      } else if (e.key === " ") {
        e.preventDefault();
        togglePlay();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [goPrev, goNext, togglePlay, minimized, covered]);
}
