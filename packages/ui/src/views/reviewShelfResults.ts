import { episodeSearch } from "./review/episodeCaption";
import { librarySearchKey } from "../lib/librarySearch";
import { displayTitle, showOf } from "../lib/episodeDisplay";
import { reviewEpisodeIdentity } from "../lib/reviewEpisodeShelf";
import type { LibraryEpisode } from "../lib/driveLibrary";
import type { ShelfEpisode, ShelfPage } from "../lib/reviewEpisodeShelf";

export function reviewShelfResults({
  prior,
  page,
  after,
  show,
  lang,
  episodes,
  query,
}: {
  prior: ShelfPage[];
  page: ShelfPage | undefined;
  after: string | undefined;
  show: string | undefined;
  lang: string;
  episodes: readonly LibraryEpisode[];
  query: string;
}) {
  // Earlier paginated servers return
  // bounded episode summaries for this request.
  const visiblePrior = after ? prior : [];
  const responses = page ? [...visiblePrior, page] : visiblePrior;
  const shows = [
    ...new Set(
      responses.flatMap((p) => p.shows ?? p.episodes.map((e) => e.show)),
    ),
  ];
  const numbered = show ? episodeSearch(query) : undefined;
  const merged = new Map<string, ShelfEpisode>();
  for (const p of responses)
    for (const row of p.episodes)
      if (
        row.show === show &&
        (!numbered || numbered.matches(show, row.title))
      ) {
        merged.set(row.key, row);
      }
  const needle = librarySearchKey(query);
  const sources = new Map<string, LibraryEpisode>();
  const covers = new Map<string, LibraryEpisode>();
  const countsByShow = new Map<string, number>();
  if (lang === "ja")
    for (const ep of episodes) {
      const name = showOf(ep) ?? "Other watching";
      covers.set(name, ep);
      countsByShow.set(name, (countsByShow.get(name) ?? 0) + 1);
      if (!show) {
        if (
          !shows.includes(name) &&
          name.toLocaleLowerCase().includes(query.toLocaleLowerCase())
        )
          shows.push(name);
        continue;
      }
      if (name !== show) continue;
      const { key, title } = reviewEpisodeIdentity({
        show: name,
        episodeId: ep.id,
        episodeTitle: displayTitle(ep),
      });
      if (
        numbered
          ? !numbered.matches(name, title)
          : !librarySearchKey(title).includes(needle) &&
            !librarySearchKey(ep.title).includes(needle)
      )
        continue;
      sources.set(key, ep);
      if (!merged.has(key))
        merged.set(key, {
          show: name,
          title,
          key,
          ready: 0,
          saved: 0,
          nextDue: null,
        });
    }
  const rows = Array.from(merged.values()).sort((a, b) =>
    a.title.localeCompare(b.title, undefined, { numeric: true }),
  );
  const totalRows = show ? rows.length : shows.length;
  function counts(name: string) {
    const found = page?.showCounts?.find((c) => c.name === name);
    if (found) return found;
    // A paginated episode response can omit part of the show.
    if (!page || page.next || after || query || !page.episodes.length) return;
    const rows = page.episodes.filter((e) => e.show === name);
    if (rows.length)
      return {
        episodes: rows.length,
        due: rows.reduce((n, e) => n + e.ready, 0),
      };
  }
  return {
    shows,
    merged,
    sources,
    covers,
    countsByShow,
    rows,
    totalRows,
    counts,
  };
}
