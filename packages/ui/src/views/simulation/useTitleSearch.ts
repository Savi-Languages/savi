import { useRef, useState } from "react";
import { trackAnalyticsEvent } from "../../lib/analytics";
import { ApiError } from "../../lib/api";
import { toSaviError, type SaviError } from "../../lib/saviError";
import { api } from "../../lib/instances";
import type { ShowSearchResult } from "../../lib/types";

type MediaType = "tv" | "movie";

// Switching between setup and search keeps the last title and results.
export function useTitleSearch(initialType: MediaType) {
  const [mediaType, selectType] = useState(initialType);
  const [query, setQuery] = useState("");
  const searchRequest = useRef(0);
  const [results, setResults] = useState<ShowSearchResult[] | null>(null);
  const [searchState, setSearchState] = useState<
    "idle" | "busy" | "unavailable" | "error"
  >("idle");
  const [searchError, setSearchError] = useState<SaviError | null>(null);

  function resetResults() {
    searchRequest.current++;
    setResults(null);
    setSearchError(null);
    setSearchState("idle");
  }

  return {
    mediaType,
    query,
    results,
    state: searchState,
    error: searchError,
    changeType(next: MediaType) {
      resetResults();
      selectType(next);
    },
    setQuery(text: string) {
      resetResults();
      setQuery(text);
    },
    onSearch(title?: string) {
      const q = (title ?? query).trim();
      if (!q || searchState === "busy") return;
      if (title) setQuery(title);
      const request = ++searchRequest.current;
      setResults(null);
      setSearchState("busy");
      trackAnalyticsEvent({ event: "simulation_search_submitted" });
      api
        .mediaSearch(q, mediaType)
        .then((res) => {
          if (request !== searchRequest.current) return;
          setResults(res.results);
          setSearchState("idle");
        })
        .catch((e) => {
          if (request !== searchRequest.current) return;
          if (e instanceof ApiError && e.status === 501) {
            setSearchState("unavailable");
          } else {
            setSearchError(
              toSaviError(e, {
                component: "ui.addSimulationFlow",
                code: "load_failed",
              }),
            );
            setSearchState("error");
          }
        });
    },
  };
}

export type TitleSearch = ReturnType<typeof useTitleSearch>;
