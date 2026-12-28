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
    const body = container.current?.closest(".reading-dialog-body");
    if (!body || pending.current === undefined) return;
    const position = pending.current;
    const frame = requestAnimationFrame(() => {
      body.scrollTop = position;
      if (ready || body.scrollTop >= position) pending.current = undefined;
    });
    return () => cancelAnimationFrame(frame);
  });
  function open(state: Omit<SearchState, "scope" | "scroll">, route?: Route) {
    const scroll =
      container.current?.closest(".reading-dialog-body")?.scrollTop ?? 0;
    openSearchResult({ ...state, scroll, scope }, route);
  }
  return { container, saved, open };
}
