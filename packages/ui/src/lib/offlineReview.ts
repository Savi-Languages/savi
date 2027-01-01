import { IndexedReadingCache } from "./reading/cache";
import { readingAccountScope } from "./reading/progress";
import {
  MAX_SESSION_SIZE,
  startSession,
  type SessionState,
} from "./reviewSession";
import type { ReviewCard } from "./types";

type Store = Pick<IndexedReadingCache, "get" | "add" | "takeIf">;
interface Saved {
  id: string;
  savedAt: number;
  cards: ReviewCard[];
}

function valid(value: unknown): value is string {
  return typeof value === "string" && !!value.trim();
}

// Keep the same sense and selection identities for the existing rating queue.
// A saved set contains no source URLs, transcripts, HTML or audio references.
function textCards(items: ReviewCard[]): ReviewCard[] {
  if (!Array.isArray(items) || !items.length || items.length > MAX_SESSION_SIZE)
    throw Error("Invalid card count");
  return items.map((card) => {
    const { lemma, direction, urgency, exploration, senses } = card;
    if (
      !valid(lemma) ||
      (direction !== "comprehension" && direction !== "production") ||
      !Number.isFinite(urgency) ||
      !Array.isArray(senses) ||
      !senses.length ||
      senses.length > 3
    )
      throw Error("Invalid review card");
    return {
      lemma,
      direction,
      urgency,
      exploration: exploration === true,
      senses: senses.map((sense) => {
        const { senseKey, gloss, generated, urgency, retrievability } = sense;
        if (
          typeof senseKey !== "string" ||
          !valid(gloss) ||
          typeof generated !== "boolean" ||
          !Number.isFinite(urgency) ||
          !Number.isFinite(retrievability)
        )
          throw Error("Invalid review meaning");
        return { senseKey, gloss, generated, urgency, retrievability };
      }),
    };
  });
}

export function offlineReview(
  lang: string,
  cache: Store = new IndexedReadingCache(),
  scope = readingAccountScope,
) {
  const owner = scope();
  const key = "offline-review-v1:" + JSON.stringify([owner, lang]);
  const current = () => {
    try {
      return owner === scope();
    } catch {
      return false;
    }
  };
  function check() {
    if (!current()) throw Error("Reopen Review for this account.");
  }
  async function read() {
    check();
    const row = await cache.get<Saved>(key);
    check();
    if (!row) return;
    if (!valid(row.id) || !Number.isSafeInteger(row.savedAt))
      throw Error("Unreadable offline review");
    try {
      const cards = textCards(row.cards);
      return { id: row.id, savedAt: row.savedAt, count: cards.length };
    } catch {
      return { id: row.id, savedAt: row.savedAt, count: 0 };
    }
  }
  async function save(session: SessionState, active = () => true) {
    check();
    if (
      session.offline ||
      session.ratings.length ||
      session.pos ||
      session.slot
    )
      throw Error("Only an unrated set can be saved.");
    const cards = textCards(session.cards);
    await cache.add<Saved>(
      key,
      {
        id: crypto.randomUUID(),
        savedAt: Date.now(),
        cards,
      },
      () => current() && active(),
    );
    check();
  }
  async function take(id: string, discard = false, active = () => true) {
    check();
    const row = await cache.takeIf<Saved>(key, (item) => {
      if (!active() || !current() || item.id !== id) return false;
      if (discard) return true;
      try {
        textCards(item.cards);
        return true;
      } catch {
        return false;
      }
    });
    check();
    if (!row) throw Error("The offline set changed. Check again.");
    if (!discard)
      return { ...startSession(textCards(row.cards)), offline: true };
  }
  return { read, save, take };
}
