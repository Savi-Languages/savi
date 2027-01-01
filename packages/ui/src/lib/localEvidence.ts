import { api } from "./instances";
import { optionalAccountSubject } from "./accountSubject";
import { japaneseWord } from "./ankiKnowledgeSnapshot";
import { showOf } from "./episodeDisplay";
import type { EpisodeSummary } from "./types";
import {
  updateEvidence,
  type Channel,
  type WordEvidence,
  type Signal,
} from "./wordKnowledge";

export function learnerKey() {
  const owner = optionalAccountSubject(api.token);
  return owner ? JSON.stringify([api.baseUrl, owner]) : null;
}

// Small shards bound parsing and quota use during playback. Only local
// aggregates live here. Account encounters travel through the event queue.
function hash(word: string) {
  let h = 0;
  for (const c of word) h = (h * 31 + c.codePointAt(0)!) | 0;
  return h;
}
function key(owner: string, word: string) {
  return "savi:skills:1:" + owner + ":" + (hash(word) & 63);
}

// Bounded counts of distinct sources. Never store titles or captions.
function include(values: number[] = [], source: string | null) {
  if (!source || values.length >= 6) return values;
  const id = hash(source);
  return values.includes(id) ? values : values.concat(id);
}

function validWord(value: WordEvidence) {
  if (!value || typeof value !== "object") return false;
  return Object.entries(value).every(
    ([key, e]) =>
      ["reading", "production", "listening"].includes(key) &&
      e &&
      [e.shows, e.episodes].every(
        (a) =>
          a === undefined ||
          (Array.isArray(a) && a.length <= 6 && a.every(Number.isInteger)),
      ) &&
      [e.at, e.hit, e.miss, e.sight, e.test].every(
        (n) => Number.isFinite(n) && n >= 0,
      ) &&
      (e.lastHitAt === undefined ||
        (Number.isSafeInteger(e.lastHitAt) &&
          e.lastHitAt >= 0 &&
          e.lastHitAt <= e.at)) &&
      Number.isFinite(e.hint) &&
      Math.abs(e.hint) <= 1.6 &&
      typeof e.last === "string",
  );
}

function shard(k: string) {
  try {
    const value = JSON.parse(localStorage.getItem(k) ?? "[]");
    if (Array.isArray(value))
      return new Map<string, WordEvidence>(
        value
          .slice(-64)
          .filter(
            (pair) =>
              Array.isArray(pair) &&
              typeof pair[0] === "string" &&
              validWord(pair[1]),
          ),
      );
  } catch {
    /* Storage is optional. */
  }
  return new Map<string, WordEvidence>();
}

export function evidenceReader() {
  const owner = learnerKey();
  const loaded = new Map<string, Map<string, WordEvidence>>();
  return (word: string) => {
    if (!owner || owner !== learnerKey()) return;
    const form = japaneseWord(word);
    const k = key(owner, form);
    if (!loaded.has(k)) loaded.set(k, shard(k));
    return loaded.get(k)?.get(form);
  };
}

export function observe(
  owner: string | null,
  words: string[],
  channel: Channel,
  signal: Signal,
  at = Date.now(),
  id = "",
  episode?: Pick<EpisodeSummary, "id" | "showId" | "show">,
) {
  if (!owner || learnerKey() !== owner) return;
  const changes = new Map<string, Map<string, WordEvidence>>();
  for (const word of words) {
    const form = japaneseWord(word);
    if (!form) continue;
    const k = key(owner, form);
    const data = changes.get(k) ?? shard(k);
    const old = data.get(form);
    let entry = updateEvidence(old?.[channel], signal, at, id);
    if (episode && channel === "listening" && signal === "exposure") {
      const episodes = include(entry.episodes, episode.id);
      const shows = include(entry.shows, episode.showId || showOf(episode));
      if (episodes !== entry.episodes || shows !== entry.shows)
        entry = { ...entry, episodes, shows };
    }
    if (old?.[channel] === entry) continue;
    data.delete(form);
    data.set(form, { ...old, [channel]: entry });
    if (data.size > 64) data.delete(data.keys().next().value!);
    changes.set(k, data);
  }
  for (const [k, data] of changes) {
    try {
      localStorage.setItem(k, JSON.stringify([...data]));
    } catch {
      /* The underlying account events still sync. */
    }
  }
}
