import { episodeLabel, episodeNumbers, showGroups } from "./episodeDisplay";
import type { LibraryEpisode } from "./driveLibrary";
import type { ShowEntry } from "./showLibrary";

/** Search titles typed with a Latin or Japanese keyboard in the same way. */
export function librarySearchKey(text: string): string {
  return text
    .normalize("NFKC")
    .toLocaleLowerCase()
    .replace(/[\s._-]+/g, " ")
    .trim();
}

// The cover represents only one episode. Search the rest of the loaded
// catalog too, keeping each series once and in its original shelf order.
export function filterShows(
  shows: ShowEntry[],
  episodes: LibraryEpisode[],
  needle: string,
) {
  if (!needle) return shows;
  const groups = showGroups(episodes);
  const matches = new Set<string>();
  const standalone = new Set<string>();
  for (const ep of episodes) {
    const { season, number } = episodeNumbers(episodeLabel(ep));
    const labels = [ep.title, season, number].join(" ");
    if (!librarySearchKey(labels).includes(needle)) continue;
    const key = groups.keyFor(ep);
    if (key === null) standalone.add(ep.id);
    else matches.add(key);
  }
  return shows.filter(
    (show) =>
      matches.has(show.key) ||
      standalone.has(show.cover.id) ||
      librarySearchKey(show.label + " " + show.cover.title).includes(needle),
  );
}
