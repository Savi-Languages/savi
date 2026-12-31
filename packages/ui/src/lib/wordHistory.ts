import type { WatchReviewItem } from "./watchReview";
import {
  withReadingLock,
  type ReadingCache,
  ReadingRepository,
  readingAccountScope,
} from "./readingRepository";
import { recordingSources } from "./recordingSources";
import { nativeEpisodeDownloads } from "./episodeDownloads";
import { daemonApi } from "./instances";
import { downloadedCue } from "./downloadedCue";

const activities = {
  reading: "Read",
  listening: "Heard",
  lookup: "Looked up",
  reply: "Used in a reply",
  echo: "Repeated with a prompt",
  encounter: "Encountered",
  rating: "Reviewed",
  check: "Checked a line",
};

export interface Evidence {
  id: string;
  kind: keyof typeof activities;
  at: number;
  meaning?: string | null;
  sense?: string | null;
  rating?: number;
  direction?: string;
  itemId?: string;
}

export function sourceType(item: WatchReviewItem) {
  if (item.reason === "Saved phrase") return "Phrase";
  if (item.reason === "Grammar pattern") return "Grammar pattern";
  if (item.reason === "Related expression") return "Related expression";
  return /\s/u.test(item.focus.trim()) ? "Phrase" : "Word";
}

export function historySense(row: WatchReviewItem) {
  const sense = row.learningPoint?.id
    ? "point:" + row.learningPoint.id
    : "meaning:" + (row.meaning ?? "").trim().toLowerCase();
  return sourceType(row) + ":" + sense;
}

export function sameHistoryLine(a: WatchReviewItem, b: WatchReviewItem) {
  return (
    a.episodeId === b.episodeId &&
    a.lineStartMs === b.lineStartMs &&
    a.lineEndMs === b.lineEndMs &&
    a.lineText === b.lineText
  );
}

export function historyGroups(
  items: WatchReviewItem[],
  term: string,
  lang: string,
) {
  const groups = new Map<string, WatchReviewItem[]>();
  for (const row of items) {
    if (row.lang !== lang || row.focus !== term) continue;
    const key = historySense(row);
    const group = groups.get(key) ?? [];
    if (!group.some((i) => sameHistoryLine(i, row))) group.push(row);
    groups.set(key, group);
  }
  return [...groups.values()];
}

const channels = {
  listening: "Listening",
  reading: "Reading",
  production: "Production",
};

export function checkResult(rating?: number) {
  return ["", "Missed", "Hard", "Remembered", "Easy"][rating ?? 0];
}

function uniqueEvents(events: Evidence[]) {
  const byId = new Map<string, Evidence>();
  for (const event of events) {
    if (
      !event ||
      typeof event.id !== "string" ||
      !event.id.trim() ||
      !Object.hasOwn(activities, event.kind) ||
      !Number.isSafeInteger(event.at) ||
      !Number.isFinite(new Date(event.at).getTime())
    )
      continue;
    // The account echoes an episode check as a generic encounter with
    // the same action ID. A separate vocabulary rating has its own ID space.
    const key = (event.kind === "rating" ? "rating:" : "contact:") + event.id;
    const prior = byId.get(key);
    if (event.kind === "check") {
      if (
        !event.itemId ||
        !Object.hasOwn(channels, event.direction ?? "") ||
        ![1, 2, 3, 4].includes(event.rating ?? 0)
      )
        continue;
    }
    if (!prior || (event.kind === "check" && prior.kind === "encounter"))
      byId.set(key, event);
  }
  return [...byId.values()].sort(
    (a, b) => b.at - a.at || b.id.localeCompare(a.id),
  );
}

export function timeline(events: Evidence[]) {
  const last = new Map<string, number>();
  return uniqueEvents(events)
    .reverse()
    .map((event) => {
      let text: string = activities[event.kind];
      if (event.kind === "check") {
        text =
          channels[event.direction as keyof typeof channels] +
          " check · " +
          checkResult(event.rating);
      }
      if (event.kind === "rating" && [1, 2, 3, 4].includes(event.rating ?? 0)) {
        const key = JSON.stringify([event.sense, event.direction]);
        const prior = event.sense ? last.get(key) : undefined;
        const delay = prior === undefined ? undefined : event.at - prior;
        const mode =
          event.direction === "production" ? "Production" : "Comprehension";
        const outcome = ["", "Forgot", "Hard", "Remembered", "Easy"][
          event.rating!
        ];
        text = mode + " · " + outcome;
        if (delay === undefined) text += " · Earlier timing unknown";
        else if (delay >= 86_400_000)
          text +=
            " · " + Math.floor(delay / 86_400_000) + "d since previous rating";
        else text += " · Less than a day since previous rating";
        if (event.sense) last.set(key, event.at);
      }
      return { ...event, text };
    })
    .reverse();
}

type Cached = { term: string; events: Evidence[] }[];

export function historyTime(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    Number.isFinite(new Date(value).getTime())
  );
}

// Store only bounded event metadata. Never copy a sentence or a recording.
export function historyCache(cache: ReadingCache, scope: string, lang: string) {
  const key = "account:" + scope + ":word-history:v1:" + lang;
  const read = async () => (await cache.get<Cached>(key)) ?? [];
  // A clear must outlive eviction, a stale response and a late queue retry.
  const marker = (term: string) =>
    key + ":cleared:" + JSON.stringify(term.trim());
  async function cutoff(term: string) {
    const at = await cache.get<number>(marker(term));
    return historyTime(at) ? at : undefined;
  }
  function write(
    term: string,
    update: (old: Evidence[]) => Evidence[],
    remote?: number | null,
  ) {
    return withReadingLock(key, async () => {
      let through = await cutoff(term);
      if (
        historyTime(remote) &&
        remote > 0 &&
        (through === undefined || remote > through)
      ) {
        await cache.put(marker(term), remote);
        through = remote;
      }
      const rows = await read();
      const current = rows
        .filter((row) => row.term.trim() === term.trim())
        .flatMap((row) => row.events);
      const rest = rows.filter((row) => row.term.trim() !== term.trim());
      const events = uniqueEvents(update(current))
        .filter((row) => through === undefined || row.at > through)
        .slice(0, 300)
        .map(({ id, at, kind, sense, meaning, direction, rating, itemId }) =>
          kind === "check"
            ? { id, at, kind, direction, rating, itemId }
            : { id, at, kind, sense, meaning, direction, rating },
        );
      if (events.length) rest.unshift({ term: term.trim(), events });
      // Keep pre-upgrade and still-offline grades when a term leaves the cache.
      const retained = rest.slice(0, 24);
      let remaining = 512;
      for (const row of rest.slice(24)) {
        const checks = row.events
          .filter((event) => event.kind === "check")
          .slice(0, remaining);
        if (checks.length) retained.push({ term: row.term, events: checks });
        remaining -= checks.length;
        if (!remaining) break;
      }
      await cache.put(key, retained);
      return events;
    });
  }
  return {
    cutoff,
    async load(term: string) {
      const rows = await read();
      const through = await cutoff(term);
      const events = rows
        .find((row) => row.term.trim() === term.trim())
        ?.events.filter((e) => through === undefined || e.at > through);
      return events?.length ? events : undefined;
    },
    record(term: string, check: Evidence) {
      return write(term, (old) => [...old, check]);
    },
    save(term: string, events?: Evidence[], clearedThrough?: number | null) {
      return write(
        term,
        (old) =>
          events ? [...events, ...old.filter((e) => e.kind === "check")] : [],
        clearedThrough,
      );
    },
  };
}

export async function recordLineCheck(
  item: Pick<WatchReviewItem, "id" | "lang" | "focus">,
  id: string,
  at: number,
  direction: keyof typeof channels,
  rating: number,
) {
  if (!item.id || !item.focus.trim()) return;
  const repo = new ReadingRepository();
  await historyCache(repo.cache, repo.scope, item.lang).record(item.focus, {
    id,
    at,
    kind: "check",
    direction,
    rating,
    itemId: item.id,
  });
}

export async function historyLine(item: WatchReviewItem, open = false) {
  const repo = new ReadingRepository();
  const stillHere = () => repo.scope === readingAccountScope();
  const book = /^reading:([0-9a-f-]{36}):(\d+)$/i.exec(item.episodeId);
  if (book) {
    const cached = await repo.cachedDocument(book[1]);
    const doc =
      cached ??
      (open && stillHere()
        ? (await repo.open(book[1])).record.document
        : undefined);
    return (
      stillHere() &&
      (cached !== undefined || doc?.id === book[1]) &&
      doc?.lang === item.lang &&
      doc.sentences[Number(book[2])]?.text === item.lineText
    );
  }
  if (await downloadedCue(item).catch(() => undefined)) return stillHere();
  if (!stillHere()) return false;
  for await (const ep of recordingSources(
    item.episodeId,
    null,
    item.lang,
    !open,
  )) {
    if (!stillHere()) return false;
    const sidecar = await (async () => {
      if (ep.source === "daemon") return daemonApi.getSidecar(ep.id);
      const saved = await nativeEpisodeDownloads()?.savedSidecar?.(ep);
      if (saved || !open) return saved;
      const { resolveSidecar } = await import("./audioSource");
      return resolveSidecar(ep);
    })().catch(() => undefined);
    if (!sidecar || !stillHere() || sidecar.lang !== item.lang) continue;
    const rows = sidecar.lines.filter(
      (row) =>
        row.sourceStartMs === item.lineStartMs && row.text === item.lineText,
    );
    if (rows.length === 1) return true;
  }
  return false;
}
