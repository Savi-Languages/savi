import { api } from "./instances";
import { guardAccount, hasLiveSession } from "./accountSubject";
import { subscribeKnowledge } from "./knowledgeChanges";
import { hasAudioTiming } from "./reading";
import { localPassages, passageDestination } from "./libraryPassages";
import { ReadingRepository, readingAccountScope } from "./readingRepository";
import {
  PASSAGE_QUOTE_LIMIT,
  passageAnchor,
  searchPassages,
  type PassageMatch,
} from "./transcriptSearch";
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

class TooManyMatches extends Error {}

export function recoveryFor(name: Category, error: unknown) {
  if (name === "search_library") return "library";
  if (name === "word_history") return "history";
  if (error instanceof TooManyMatches) return "broad";
  if (
    !hasLiveSession(api.token ?? "") ||
    (error as { status?: number } | null)?.status === 401
  )
    return "login";
  return "summary";
}

function excerpt(line: PassageMatch, query: string) {
  const { text } = line;
  if (text.length <= PASSAGE_QUOTE_LIMIT) return text;
  const at = passageAnchor(line, query);
  let start = Math.max(
    0,
    Math.min(text.length - PASSAGE_QUOTE_LIMIT, at - 100),
  );
  if (/[\uDC00-\uDFFF]/u.test(text[start])) start++;
  const end = start + PASSAGE_QUOTE_LIMIT;
  return text.slice(
    start,
    /[\uD800-\uDBFF]/u.test(text[end - 1]) ? end - 1 : end,
  );
}

export function assistantSession(lang: string, allowed: Access) {
  const repo = new ReadingRepository();
  const check = guardAccount(api);
  const session = crypto.randomUUID();
  const controller = new AbortController();
  const { signal } = controller;
  const refs = new Map<string, () => ReturnType<typeof passageDestination>>();
  function revoke() {
    unsubscribe();
    refs.clear();
    controller.abort();
  }
  const verify = () => {
    signal.throwIfAborted();
    try {
      check();
      if (!api.token || repo.scope !== readingAccountScope())
        throw Error("Reopen for the current account");
    } catch (error) {
      revoke();
      throw error;
    }
  };
  // A quick sign-out and return to the same account can fit between polls.
  const unsubscribe = subscribeKnowledge(() => {
    try {
      verify();
    } catch {
      /* verify already ended this session. */
    }
  });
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
      if (offset) return { rows: [], more: false };
      // The account API searches by substring. An exact match can be
      // behind a full page of more frequently encountered compounds.
      let cursor = 0;
      for (let page = 0; page < 5; page++) {
        if (!hasLiveSession(api.token ?? ""))
          throw new Error("Sign in again to read the account summary.");
        const { words, total } = await api.wordsList(lang, {
          q: query,
          limit: 200,
          offset: cursor,
          sort: "alpha",
        });
        verify();
        const row = words.find((w) => w.lemma === query);
        if (row)
          return {
            rows: [{ exposures: row.exposures, dueAtMs: row.dueAtMs }],
            more: false,
          };
        cursor += words.length;
        if (!words.length || cursor >= total) return { rows: [], more: false };
      }
      throw new TooManyMatches("Too many matches to verify this summary.");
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
    // Recency can change between two pages without any change to the lines.
    for (const source of [...sources].sort((a, b) =>
      a.id.localeCompare(b.id),
    )) {
      const title = source.title.slice(0, 120);
      // Filter on the title the learner can supply, before taking five rows.
      if (
        excludeTitle &&
        (title === excludeTitle || source.title === excludeTitle)
      )
        continue;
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
          title,
          quote: excerpt(line, query),
          matchedBy: line.match,
          hasAudioTiming: hasAudioTiming(line),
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
    citation(ref: string) {
      if (!refs.has(ref)) return;
      try {
        verify();
        return refs.get(ref);
      } catch {
        return;
      }
    },
    revoke,
  };
}
