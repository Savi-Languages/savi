import ChoiceGroup from "../../coast/ChoiceGroup";
import { Glyph } from "../../coast/studio/Glyph";
import LoadingLabel from "../LoadingLabel";
import { useReadingSummaries } from "../../lib/useReadingSummaries";
import { matchesLanguage } from "../../lib/languageTag";
import { latestEpisodeReadings } from "../../lib/episodeReading";
import { useAppLang } from "../../lib/appLang";
import type { ShowSearchResult, ShowSimulationSummary } from "../../lib/types";
import Icon from "../Icon";
import type { TitleSearch } from "./useTitleSearch";
import FaultNotice from "../FaultNotice";

export const ACCEPT_SUBTITLES =
  ".srt,.vtt,.xml,.ttml,.dfxp,text/plain,text/xml,application/xml";

export function SearchStep({
  suggestions,
  changeType,
  mediaType,
  query,
  setQuery,
  results,
  state,
  error,
  onSearch,
  onPick,
}: TitleSearch & {
  suggestions: readonly ShowSimulationSummary[];
  onPick(hit: ShowSearchResult): void;
}) {
  const isTv = mediaType === "tv";
  const { books } = useReadingSummaries();
  const lang = useAppLang();
  const relevant = suggestions.filter((s) => s.mediaType === mediaType);
  const items: ShowSearchResult[] =
    results ??
    (query.trim()
      ? []
      : relevant
          .filter(
            (s, i) =>
              relevant.findIndex((row) => row.tmdbId === s.tmdbId) === i,
          )
          .slice(0, 4)
          .map(({ tmdbId, title, posterUrl }) => ({
            tmdbId,
            title,
            posterUrl,
            year: null,
          })));

  const library = new Set<string>();
  if (isTv && !query.trim() && !results && items.length < 4) {
    for (const book of latestEpisodeReadings(books ?? [])) {
      const title = book.source?.showTitle?.trim();
      if (
        title &&
        !book.progress.archived &&
        matchesLanguage(book.lang, lang) &&
        !relevant.some((row) => row.title.trim() === title)
      )
        library.add(title);
      if (library.size + items.length >= 4) break;
    }
  }

  return (
    <div className="coast-title-search">
      <ChoiceGroup
        kind="filter"
        label="Search category"
        options={[
          { value: "tv", label: "Shows" },
          { value: "movie", label: "Movies" },
        ]}
        value={mediaType}
        onChange={changeType}
      />
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          onSearch();
        }}
      >
        <Icon name="search" />
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          aria-label={isTv ? "Show name" : "Film name"}
          placeholder={isTv ? "Search shows" : "Search movies"}
          autoFocus
          className={
            "min-w-0 flex-1 rounded-md border border-border bg-bg px-3 py-2 " +
            "text-sm text-text"
          }
        />
        <button
          type="submit"
          hidden={!query.trim()}
          disabled={state === "busy" || !query.trim()}
          className={
            "rounded-[10px] bg-accent px-3 py-2 text-sm font-medium " +
            "text-accent-ink disabled:opacity-50"
          }
        >
          {state === "busy" ? (
            <LoadingLabel>Searching…</LoadingLabel>
          ) : (
            "Search"
          )}
        </button>
      </form>

      {state === "unavailable" && (
        <p className="text-sm text-muted">
          {isTv ? "Show" : "Movie"} search isn't configured on this server.
        </p>
      )}
      {state === "error" && error !== null && <FaultNotice fault={error} />}
      {results !== null && results.length === 0 && state === "idle" && (
        <p className="text-sm text-muted">Nothing matched.</p>
      )}

      {(items.length > 0 || library.size > 0) && (
        <>
          <h3>{results ? "Search results" : "Try a title"}</h3>
          <ul>
            {items.map((hit, index) => (
              <li key={hit.tmdbId}>
                <button
                  type="button"
                  className="coast-sheet-row"
                  onClick={() => onPick(hit)}
                >
                  {hit.posterUrl ? (
                    <img src={hit.posterUrl} alt="" />
                  ) : (
                    <b data-coast-art="">
                      <Glyph name={index % 2 ? "Train" : "Harbor"} />
                    </b>
                  )}
                  <span>
                    {hit.title}
                    {hit.year ? (
                      <small>{hit.year}</small>
                    ) : !results ? (
                      <small>{isTv ? "Show" : "Movie"}</small>
                    ) : null}
                  </span>
                  {relevant.some((row) => row.tmdbId === hit.tmdbId) && (
                    <em>Added</em>
                  )}
                </button>
              </li>
            ))}
            {Array.from(library, (title, index) => (
              <li key={"library:" + title}>
                <button
                  type="button"
                  className="coast-sheet-row"
                  onClick={() => onSearch(title)}
                >
                  <b data-coast-art="">
                    <Glyph name={index % 2 ? "Market" : "Train"} />
                  </b>
                  <span>
                    {title}
                    <small>Search for this show from your library</small>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
