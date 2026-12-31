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
  shows?: string[];
  showCounts?: { name: string; episodes: number; due: number }[];
  episodes: ShelfEpisode[];
  items: WatchReviewItem[];
  next: string | null;
}
export interface ShelfQuery {
  lang: string;
  all: boolean;
  shows?: boolean;
  q?: string;
  show?: string;
  episode?: string;
  after?: string;
  ids?: string[];
  limit: number;
}

/** Only an explicit season/episode label inside the same named show joins
 * Reading and watching sources. A free-form title is never an identity. */
export function reviewEpisodeIdentity(
  item: Pick<WatchReviewItem, "episodeId" | "show" | "episodeTitle">,
) {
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
// A subtitle selection is recorded before the user action is committed.
// Older bookmarks without the independent saved flag still count.
export function isUncommittedBookmark(item: WatchReviewItem) {
  return (
    item.kind === "bookmark" &&
    item.state === "bookmark" &&
    item.bookmarked === false &&
    !item.feedback
  );
}
export function reviewReadyAt(item: WatchReviewItem): number | null {
  if (isUncommittedBookmark(item)) return null;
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
function order([show, title, key]: EpisodeOrder) {
  return [sortKey(show), show, sortKey(title), title, key];
}
function compare(left: readonly string[], right: readonly string[]) {
  for (let i = 0; i < left.length; i++)
    if (left[i] !== right[i]) return left[i] < right[i] ? -1 : 1;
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

interface Group {
  key: string;
  show: string;
  title: string;
  order: string[];
  search: string;
  times: number[];
  items: WatchReviewItem[];
  sortedItems: boolean;
}

function indexLanguage(items: readonly WatchReviewItem[], lang: string) {
  const known = new Set(
    items
      .filter((i) => i.lang === lang && i.feedback === "already_known")
      .map((i) => i.focus.trim())
      .filter(Boolean),
  );
  const byKey = new Map<string, Group>();
  for (const item of items) {
    if (
      item.lang !== lang ||
      item.dismissed ||
      isUncommittedBookmark(item) ||
      item.feedback === "already_known" ||
      known.has(item.focus.trim())
    )
      continue;
    const show = item.show.trim() || "Other watching";
    const { key, title } = reviewEpisodeIdentity(item);
    const id = JSON.stringify([show, key]);
    let group = byKey.get(id);
    if (!group) {
      group = {
        key,
        show,
        title,
        search: "",
        order: order([show, title, key]),
        times: [],
        items: [],
        sortedItems: false,
      };
      byKey.set(id, group);
    } else if (group.title !== title) {
      const alternative = order([show, title, key]);
      if (compare(alternative, group.order) < 0) {
        group.title = title;
        group.order = alternative;
      }
    }
    group.items.push(item);
    const at = reviewReadyAt(item);
    if (at !== null) group.times.push(at);
  }
  const groups = [...byKey.values()].sort((a, b) => compare(a.order, b.order));
  for (const group of groups) {
    group.search = librarySearchKey(group.show + " " + group.title);
    group.times.sort((a, b) => a - b);
  }
  return { groups, byKey };
}

// A fresh legacy download or local grade replaces the snapshot. Reuse its
// per-language ordering for typing, pagination and foreground refreshes.
const snapshots = new WeakMap<
  readonly WatchReviewItem[],
  Map<string, ReturnType<typeof indexLanguage>>
>();

function readyCount(times: number[], now: number) {
  let lo = 0,
    hi = times.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (times[mid] <= now) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function compareCard(
  item: WatchReviewItem,
  start: number,
  created: number,
  id: string,
) {
  return (
    item.lineStartMs - start ||
    item.createdAtMs - created ||
    (item.id < id ? -1 : item.id > id ? 1 : 0)
  );
}

// Used after the learner explicitly opens a legacy collection. Original
// IDs and timings stay on the cards even when two sources share a shelf row.
export function legacyShelfPage(
  items: readonly WatchReviewItem[],
  query: ShelfQuery,
  now: number,
): ShelfPage {
  let languages = snapshots.get(items);
  if (!languages) {
    languages = new Map();
    snapshots.set(items, languages);
  }
  let index = languages.get(query.lang);
  if (!index) {
    index = indexLanguage(items, query.lang);
    languages.set(query.lang, index);
  }
  const page: ShelfPage = { episodes: [], items: [], next: null };
  const limit = Math.max(1, Math.min(32, query.limit));
  if (query.episode) {
    const group = index.byKey.get(JSON.stringify([query.show, query.episode]));
    if (!group) return page;
    if (!group.sortedItems) {
      group.items.sort((a, b) =>
        compareCard(a, b.lineStartMs, b.createdAtMs, b.id),
      );
      group.sortedItems = true;
    }
    const cursor: [number, number, string] | undefined = query.after
      ? JSON.parse(query.after)
      : undefined;
    for (const item of group.items) {
      const at = reviewReadyAt(item);
      if (
        at === null ||
        at > now ||
        (query.ids && !query.ids.includes(item.id)) ||
        (cursor && compareCard(item, ...cursor) <= 0)
      )
        continue;
      if (page.items.length === limit) {
        const last = page.items[limit - 1];
        page.next = JSON.stringify([
          last.lineStartMs,
          last.createdAtMs,
          last.id,
        ]);
        break;
      }
      page.items.push(item);
    }
    return page;
  }
  const search = librarySearchKey(query.q ?? "");
  if (query.shows) {
    const names: string[] = [];
    const after: string | undefined = query.after
      ? JSON.parse(query.after)
      : undefined;
    const cursor = after === undefined ? null : [sortKey(after), after];
    for (const group of index.groups) {
      if (
        names.at(-1) === group.show ||
        !group.search.includes(search) ||
        (cursor && compare(group.order.slice(0, 2), cursor) <= 0) ||
        (!query.all && !readyCount(group.times, now))
      )
        continue;
      if (names.length === limit) {
        page.next = JSON.stringify(names.at(-1));
        break;
      }
      names.push(group.show);
    }
    const totals = new Map(
      names.map((name) => [name, { name, episodes: 0, due: 0 }]),
    );
    for (const group of index.groups) {
      const total = totals.get(group.show);
      if (!total) continue;
      total.episodes++;
      total.due += readyCount(group.times, now);
    }
    return { ...page, shows: names, showCounts: [...totals.values()] };
  }
  const after = query.after ? order(JSON.parse(query.after)) : null;
  for (const group of index.groups) {
    if (
      (query.show && group.show !== query.show) ||
      (after && compare(group.order, after) <= 0) ||
      !group.search.includes(search)
    )
      continue;
    const ready = readyCount(group.times, now);
    if (!query.all && !ready) continue;
    if (page.episodes.length === limit) {
      const last = page.episodes[limit - 1];
      page.next = JSON.stringify([last.show, last.title, last.key]);
      break;
    }
    page.episodes.push({
      key: group.key,
      show: group.show,
      title: group.title,
      ready,
      saved: group.items.length,
      nextDue: group.times[ready] ?? null,
    });
  }
  return page;
}
