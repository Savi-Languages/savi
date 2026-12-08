import { librarySearchKey } from "./librarySearch";
import type { WatchReviewItem } from "./watchReview";

export interface ShelfEpisode {
  key: string;
  show: string;
  title: string;
  saved: number;
  ready: number;
  nextDue: number | null;
}
export interface ShelfPage {
  preparing?: boolean;
  episodes: ShelfEpisode[];
  items: WatchReviewItem[];
  next: string | null;
}
export interface ShelfQuery {
  lang: string;
  all: boolean;
  q?: string;
  show?: string;
  episode?: string;
  after?: string;
  ids?: string[];
  limit: number;
}

/** Only an explicit season/episode label inside the same named show joins
 * Reading and watching sources. A free-form title is never an identity. */
export function reviewEpisodeIdentity(item: WatchReviewItem) {
  const show = item.show.trim();
  const title = item.episodeTitle.trim();
  const number =
    /^(?:(.+?)\s+)?s(\d{1,3})e(\d{1,4})(?:\s+episode\s+(\d{1,4}))?$/i.exec(
      title,
    );
  if (
    show &&
    !["other watching", "reading", "unknown show"].includes(
      show.toLowerCase(),
    ) &&
    number &&
    (!number[1] || number[1].toLowerCase() === show.toLowerCase()) &&
    (!number[4] || Number(number[4]) === Number(number[3]))
  ) {
    const marker =
      "S" +
      String(Number(number[2])).padStart(2, "0") +
      "E" +
      String(Number(number[3])).padStart(2, "0");
    return {
      key: JSON.stringify(["numbered", marker]),
      title: show + " " + marker,
    };
  }
  const source = item.episodeId.replace(/^(reading:[^:]+):[0-9]+$/, "$1");
  return {
    key: JSON.stringify(["source", source]),
    title: title || "Saved moments",
  };
}
export function reviewReadyAt(item: WatchReviewItem): number | null {
  if ((item.state ?? "scheduled") === "scheduled") return item.dueAtMs;
  return item.kind === "discovery" ? null : 0;
}
function sortKey(text: string) {
  return librarySearchKey(text).replace(/[0-9]+/g, (digits) => {
    const value = digits.replace(/^0+/, "");
    return "\u0001" + String(value.length).padStart(8, "0") + value;
  });
}
type EpisodeOrder = [string, string, string];
function compareEpisode(a: EpisodeOrder, b: EpisodeOrder) {
  for (const [left, right] of [
    [sortKey(a[0]), sortKey(b[0])],
    [a[0], b[0]],
    [sortKey(a[1]), sortKey(b[1])],
    [a[1], b[1]],
    [a[2], b[2]],
  ]) {
    if (left !== right) return left < right ? -1 : 1;
  }
  return 0;
}
export function reviewShelfUrl(query: ShelfQuery) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== "")
      params.set(
        key,
        Array.isArray(value) ? JSON.stringify(value) : String(value),
      );
  }
  return "/episodes?" + params;
}

// Used only after an explicit legacy-server load. Preserve the original item
// identifiers and timings so selecting a grouped book still replays its cue.
export function legacyShelfPage(
  items: WatchReviewItem[],
  query: ShelfQuery,
  now: number,
): ShelfPage {
  const known = new Set(
    items
      .filter(
        (i) =>
          i.lang === query.lang &&
          i.feedback === "already_known" &&
          i.focus.trim(),
      )
      .map((i) => i.focus.trim()),
  );
  const episodes = new Map<string, ShelfEpisode>();
  const cards: WatchReviewItem[] = [];
  for (const item of items) {
    const show = item.show.trim() || "Other watching";
    if (
      item.lang !== query.lang ||
      item.dismissed ||
      item.feedback === "already_known" ||
      known.has(item.focus.trim()) ||
      (query.show && show !== query.show)
    )
      continue;
    const { key, title } = reviewEpisodeIdentity(item);
    const at = reviewReadyAt(item);
    const ready = at !== null && at <= now;
    if (query.episode) {
      if (
        query.episode === key &&
        ready &&
        (!query.ids || query.ids.includes(item.id))
      )
        cards.push(item);
      continue;
    }
    const id = JSON.stringify([show, key]);
    const group = episodes.get(id) ?? {
      key,
      show,
      title,
      saved: 0,
      ready: 0,
      nextDue: null,
    };
    group.saved++;
    if (ready) group.ready++;
    if (
      at !== null &&
      at > now &&
      (group.nextDue === null || at < group.nextDue)
    )
      group.nextDue = at;
    if (compareEpisode([show, title, key], [show, group.title, key]) < 0)
      group.title = title;
    episodes.set(id, group);
  }
  const page: ShelfPage = { episodes: [], items: [], next: null };
  if (query.episode) {
    cards.sort(
      (a, b) =>
        a.lineStartMs - b.lineStartMs ||
        a.createdAtMs - b.createdAtMs ||
        a.id.localeCompare(b.id),
    );
    const cursor: [number, number, string] | undefined = query.after
      ? JSON.parse(query.after)
      : undefined;
    const remaining = !cursor
      ? cards
      : cards.filter(
          (i) =>
            (i.lineStartMs - cursor[0] ||
              i.createdAtMs - cursor[1] ||
              i.id.localeCompare(cursor[2])) > 0,
        );
    page.items = remaining.slice(0, query.limit);
    if (remaining.length > query.limit) {
      const last = page.items[page.items.length - 1];
      page.next = JSON.stringify([last.lineStartMs, last.createdAtMs, last.id]);
    }
    return page;
  }
  const search = librarySearchKey(query.q ?? "");
  const sorted = [...episodes.values()]
    .filter(
      (e) =>
        (query.all || e.ready) &&
        librarySearchKey(e.show + " " + e.title).includes(search),
    )
    .sort((a, b) =>
      compareEpisode([a.show, a.title, a.key], [b.show, b.title, b.key]),
    );
  const cursor: EpisodeOrder | undefined = query.after
    ? JSON.parse(query.after)
    : undefined;
  const remaining = cursor
    ? sorted.filter((e) => compareEpisode([e.show, e.title, e.key], cursor) > 0)
    : sorted;
  page.episodes = remaining.slice(0, query.limit);
  if (remaining.length > query.limit) {
    const last = page.episodes[page.episodes.length - 1];
    page.next = JSON.stringify([last.show, last.title, last.key]);
  }
  return page;
}
