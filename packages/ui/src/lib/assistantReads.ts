import { api } from "./instances";
import { guardAccount } from "./accountSubject";
import { localPassages, passageDestination } from "./libraryPassages";
import { ReadingRepository, readingAccountScope } from "./readingRepository";
import { searchPassages } from "./transcriptSearch";
import { historyCache, timeline } from "./wordHistory";

export const categories = {
  search_library: "Transcript excerpts, titles and timestamps",
  word_history: "Recent activities in your offline word history",
  review_summary: "Cloud vocabulary counts and next review date",
};
export type Category = keyof typeof categories;
export interface ApprovedQuery {
  name: Category;
  query: string;
  offset: number;
  id: string;
  excludeTitle?: string;
}
export type Access = Record<Category, boolean>;
export const denied: Access = {
  search_library: false,
  word_history: false,
  review_summary: false,
};

export function assistantSession(lang: string, allowed: Access) {
  const repo = new ReadingRepository();
  const check = guardAccount(api);
  const session = crypto.randomUUID();
  const controller = new AbortController();
  const { signal } = controller;
  const refs = new Map<string, () => ReturnType<typeof passageDestination>>();
  const verify = () => {
    signal.throwIfAborted();
    check();
    if (!api.token || repo.scope !== readingAccountScope())
      throw Error("Reopen for the current account");
  };
  async function read({ name, query, offset, excludeTitle }: ApprovedQuery) {
    verify();
    if (
      !Object.hasOwn(categories, name) ||
      !allowed[name] ||
      typeof query !== "string" ||
      !query.trim() ||
      query.length > 128 ||
      !Number.isInteger(offset) ||
      offset < 0 ||
      offset > 1000
    )
      return;
    if (name === "word_history") {
      const events = await historyCache(repo.cache, repo.scope, lang).load(
        query,
      );
      verify();
      const list = timeline(events ?? []);
      return {
        rows: list.slice(offset, offset + 5).map((e) => ({
          activity: e.text,
          rating: e.kind === "rating" ? e.rating : undefined,
          occurredAtMs: e.at,
        })),
        more: list.length > offset + 5,
      };
    }
    if (name === "review_summary") {
      const { words } = await api.wordsList(lang, { q: query });
      verify();
      const row = words.find((w) => w.lemma === query);
      return {
        rows:
          row && !offset
            ? [
                {
                  exposures: row.exposures,
                  dueAtMs: row.dueAtMs,
                },
              ]
            : [],
        more: false,
      };
    }
    const { books } = await repo.listCached();
    verify();
    const { sources, incomplete } = await localPassages(
      repo,
      books,
      lang,
      signal,
    );
    verify();
    const rows = [];
    let skip = offset;
    for (const source of sources) {
      if (source.title === excludeTitle) continue;
      const matches = searchPassages(source.lines, query);
      for (const line of matches) {
        if (skip > 0) {
          skip--;
          continue;
        }
        if (rows.length === 5) return { rows, more: true };
        const ref = crypto.randomUUID();
        if (refs.size >= 50) refs.delete(refs.keys().next().value!);
        // Keep a reference only in this session. Recheck the exact line and
        // current account again before a learner chooses to open it.
        refs.set(ref, async () => {
          verify();
          const route = await passageDestination(repo, source, line);
          verify();
          return route;
        });
        rows.push({
          ref,
          title: source.title.slice(0, 120),
          quote: line.text.slice(0, 360),
          startMs: line.sourceCue?.startMs ?? line.startMs ?? null,
          endMs: line.sourceCue?.endMs ?? line.endMs ?? null,
        });
      }
    }
    if (incomplete && !rows.length) throw Error("Reconnect the local library");
    return { rows, more: false };
  }
  return {
    read: async (query: ApprovedQuery) => {
      const result = await read(query);
      verify();
      return result && { ...result, session };
    },
    verify,
    signal,
    citation: (ref: string) => refs.get(ref),
    revoke() {
      controller.abort();
      refs.clear();
    },
  };
}
