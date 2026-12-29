import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import { navigate, routeToPath } from "../../lib/navigation";
import type { ReadingSummary } from "../../lib/reading";

export function useReadingShelfFocus(
  returnTarget: RefObject<string | null>,
  books: ReadingSummary[],
  onlineOnly: ReadingSummary[],
) {
  const shelfElement = useRef<HTMLElement>(null);
  useEffect(() => {
    const cancelReturn = () => {
      returnTarget.current = null;
    };
    const inputs = ["pointerdown", "keydown", "wheel", "touchstart"] as const;
    for (const event of inputs)
      document.addEventListener(event, cancelReturn, {
        capture: true,
        passive: true,
      });
    return () => {
      for (const event of inputs)
        document.removeEventListener(event, cancelReturn, true);
    };
  }, [returnTarget]);
  useLayoutEffect(() => {
    if (!returnTarget.current) return;
    // A cached row can move into Continue reading when progress arrives.
    // Keep its identity until the next gesture and focus the mounted copy.
    const frame = requestAnimationFrame(() => {
      const target = returnTarget.current;
      if (!target) return;
      const button = Array.from(
        shelfElement.current?.querySelectorAll<HTMLButtonElement>(
          "button[data-scroll-anchor]",
        ) ?? [],
      ).find((candidate) => candidate.dataset.scrollAnchor === target);
      const focused = document.activeElement;
      if (!button || focused === button) return;
      if (focused && focused !== document.body && focused.isConnected) return;
      button.focus({ preventScroll: true });
      if (document.activeElement === button)
        button.scrollIntoView?.({
          block: "nearest",
          inline: "nearest",
          behavior: "instant",
        });
    });
    return () => cancelAnimationFrame(frame);
  }, [books, onlineOnly, returnTarget]);
  function shelfLink(destination: { bookId: string }) {
    const route = { page: "reading" as const, ...destination };
    const path = routeToPath(route);
    return {
      "data-scroll-anchor": path,
      onClick() {
        returnTarget.current = path;
        navigate(route);
      },
    };
  }
  return { shelfElement, shelfLink };
}
