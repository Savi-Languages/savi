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

const activities = {
  reading: "Read",
  listening: "Heard",
  lookup: "Looked up",
  reply: "Used in a reply",
  echo: "Repeated with a prompt",
  encounter: "Encountered",
  rating: "Reviewed",
};

export interface Evidence {
  id: string;
  kind: keyof typeof activities;
  at: number;
  meaning?: string | null;
  sense?: string | null;
  rating?: number;
  direction?: string;
}

export function historyGroups(
  items: WatchReviewItem[],
  term: string,
  lang: string,
) {
  const groups = new Map<string, WatchReviewItem[]>();
  for (const row of items) {
    if (row.lang !== lang || row.focus !== term) continue;
    const key = row.learningPoint?.id
      ? "point:" + row.learningPoint.id
      : "meaning:" + (row.meaning ?? "").trim().toLowerCase();
    const group = groups.get(key) ?? [];
    if (
      !group.some(
        (i) =>
          i.episodeId === row.episodeId &&
          i.lineStartMs === row.lineStartMs &&
          i.lineEndMs === row.lineEndMs &&
          i.lineText === row.lineText,
      )
    )
      group.push(row);
    groups.set(key, group);
  }
  return [...groups.values()];
}

export function timeline(events: Evidence[]) {
  const last = new Map<string, number>();
  const seen = new Set<string>();
  return [...events]
    .filter((event) => {
      const id = event.kind + ":" + event.id;
      if (
        !Object.hasOwn(activities, event.kind) ||
        !Number.isSafeInteger(event.at) ||
        seen.has(id)
      )
        return false;
      seen.add(id);
      return true;
    })
    .sort((a, b) => a.at - b.at || a.id.localeCompare(b.id))
    .map((event) => {
      let text: string = activities[event.kind];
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

// Store only bounded event metadata. Never copy a sentence or a recording.
export function historyCache(cache: ReadingCache, scope: string, lang: string) {
  const key = "account:" + scope + ":word-history:v1:" + lang;
  const read = async () => (await cache.get<Cached>(key)) ?? [];
  return {
    async load(term: string) {
      return (await read()).find((row) => row.term === term)?.events;
    },
    save(term: string, events?: Evidence[]) {
      return withReadingLock(key, async () => {
        const rows = (await read()).filter((row) => row.term !== term);
        if (events?.length)
          rows.unshift({
            term,
            events: events
              .slice(0, 200)
              .map(({ id, at, kind, sense, meaning, direction, rating }) => ({
                id,
                at,
                kind,
                sense,
                meaning,
                direction,
                rating,
              })),
          });
        await cache.put(key, rows.slice(0, 24));
      });
    },
  };
}

export async function historyLine(item: WatchReviewItem) {
  const repo = new ReadingRepository();
  const stillHere = () => repo.scope === readingAccountScope();
  const book = /^reading:([0-9a-f-]{36}):(\d+)$/i.exec(item.episodeId);
  if (book) {
    const doc = await repo.cachedDocument(book[1]);
    return (
      stillHere() &&
      doc?.lang === item.lang &&
      doc.sentences[Number(book[2])]?.text === item.lineText
    );
  }
  for await (const ep of recordingSources(
    item.episodeId,
    null,
    item.lang,
    true,
  )) {
    if (!stillHere()) return false;
    const sidecar =
      ep.source === "daemon"
        ? await daemonApi.getSidecar(ep.id)
        : await nativeEpisodeDownloads()?.savedSidecar?.(ep);
    if (!sidecar || !stillHere() || sidecar.lang !== item.lang) continue;
    const rows = sidecar.lines.filter(
      (row) =>
        row.sourceStartMs === item.lineStartMs && row.text === item.lineText,
    );
    if (rows.length === 1) return true;
  }
  return false;
}
