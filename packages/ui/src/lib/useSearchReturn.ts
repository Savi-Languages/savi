import { useLayoutEffect, useRef } from "react";
import {
  dismissSearch,
  openSearchResult,
  restoredSearch,
  showingSearchResult,
  type Route,
  type SearchState,
} from "./navigation";

export function useSearchReturn(
  scope: string,
  reopen: (visible: boolean) => void,
) {
  const open = useRef(reopen);
  open.current = reopen;
  useLayoutEffect(() => {
    const back = () => {
      if (restoredSearch(scope)) open.current(true);
      else if (showingSearchResult(scope)) open.current(false);
    };
    back();
    window.addEventListener("popstate", back);
    return () => window.removeEventListener("popstate", back);
  }, [scope]);
  return () => dismissSearch(scope);
}

export function useSearchList(scope: string, ready: boolean) {
  const container = useRef<HTMLDivElement>(null);
  const saved = useRef(restoredSearch(scope)).current;
  const pending = useRef(saved?.scroll);
  useLayoutEffect(() => {
    const content = container.current;
    const body = content?.closest(".reading-dialog-body");
    if (!content || !body || pending.current === undefined) return;
    let frame: number | undefined;
    const restore = () => {
      if (frame !== undefined) cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const position = pending.current;
        if (position === undefined) return;
        body.scrollTop = position;
        if (ready && Math.abs(body.scrollTop - position) < 1)
          pending.current = undefined;
      });
    };
    const observer = new ResizeObserver(restore);
    observer.observe(content);
    observer.observe(body);
    restore();
    return () => {
      observer.disconnect();
      if (frame !== undefined) cancelAnimationFrame(frame);
    };
  });
  function open(state: Omit<SearchState, "scope" | "scroll">, route?: Route) {
    const scroll =
      container.current?.closest(".reading-dialog-body")?.scrollTop ?? 0;
    openSearchResult({ ...state, scroll, scope }, route);
  }
  return { container, saved, open };
}
