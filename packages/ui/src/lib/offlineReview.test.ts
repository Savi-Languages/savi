import { expect, it } from "vitest";
import { offlineReview } from "./offlineReview";
import { flip, rate, startSession, undo } from "./reviewSession";
import type { ReviewCard } from "./types";

const card: ReviewCard = {
  lemma: "雨",
  direction: "comprehension",
  exploration: true,
  urgency: 1,
  contexts: [{ atMs: 1, surface: "雨", source: "episode:sample:line:0" }],
  senses: [
    {
      senseKey: "rain",
      gloss: "rain shower",
      urgency: 1,
      generated: false,
      retrievability: 0.4,
    },
  ],
};
const session = () => startSession([card]);
function fixture() {
  const rows = new Map<string, unknown>();
  let owner = "synthetic-owner";
  let full = false;
  const cache = {
    async get<T>(key: string) {
      return rows.get(key) as T | undefined;
    },
    async add<T>(key: string, value: T, active = () => true) {
      if (!active()) throw Error("Cancelled");
      if (rows.has(key) || full) throw Error("Storage unavailable");
      rows.set(key, value);
    },
    async takeIf<T>(key: string, matches: (item: T) => boolean) {
      const row = rows.get(key) as T | undefined;
      if (row && matches(row)) {
        rows.delete(key);
        return row;
      }
    },
  };
  const open = (lang = "ja") => offlineReview(lang, cache, () => owner);
  return {
    rows,
    open,
    switchTo: (name: string) => {
      owner = name;
    },
    fill: () => {
      full = true;
    },
  };
}

it("restores one text set after restart without source data", async () => {
  const { rows, open } = fixture();
  await open().save(session());
  expect(JSON.stringify([...rows.values()])).not.toContain("episode:");
  const ready = await open().read();
  expect(ready?.count).toBe(1);
  const loaded = await open().take(ready!.id);
  expect(loaded?.offline).toBe(true);
  expect(loaded?.cards[0].contexts).toBeUndefined();
  const first = rate(flip(loaded!), 3);
  expect(first.rated).toMatchObject({
    lemma: "雨",
    senseKey: "rain",
    selection: "exploration",
    rating: 3,
  });
  expect(first.state.offline).toBe(true);
  const undone = undo(first.state);
  expect(undone.state.offline).toBe(true);
  expect(undone.state.ratings).toEqual([]);
  expect(await open().read()).toBeUndefined();
  await expect(open().save(undone.state)).rejects.toThrow();
});

it("keeps accounts, hosts and languages separate across awaits", async () => {
  const { open, switchTo } = fixture();
  const set = open();
  await set.save(session());
  const ready = await set.read();
  expect(await open("es").read()).toBeUndefined();
  const pending = set.read();
  switchTo("other-host|synthetic-owner");
  await expect(pending).rejects.toThrow("account");
  expect(await open().read()).toBeUndefined();
  switchTo("other-owner");
  await expect(set.save(session())).rejects.toThrow("account");
  await expect(set.take(ready!.id)).rejects.toThrow("account");
  expect(await open().read()).toBeUndefined();
  switchTo("synthetic-owner");
  expect(await set.read()).toEqual(ready);
});

it("keeps the copy if the view closed before a claim", async () => {
  const { open } = fixture();
  const set = open();
  await expect(set.save(session(), () => false)).rejects.toThrow();
  expect(await set.read()).toBeUndefined();
  await set.save(session());
  const saved = await set.read();
  await expect(set.take(saved!.id, false, () => false)).rejects.toThrow();
  expect(await set.read()).toEqual(saved);
});

it("prevents duplicate opens, replacement and stale removal", async () => {
  const { open } = fixture();
  await open().save(session());
  const { id } = (await open().read())!;
  await expect(open().save(session())).rejects.toThrow();
  const attempts = await Promise.allSettled([open().take(id), open().take(id)]);
  expect(attempts.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  await open().save(session());
  await expect(open().take(id, true)).rejects.toThrow();
  const next = await open().read();
  expect(next?.id).not.toBe(id);
  await open().take(next!.id, true);
  expect(await open().read()).toBeUndefined();
});

it("never moves an invalid or already rated set into storage", async () => {
  const { open, rows, fill } = fixture();
  const set = open();
  await expect(set.save(rate(flip(session()), 1).state)).rejects.toThrow();
  await expect(set.save(startSession([]))).rejects.toThrow();
  await expect(set.save(startSession(Array(101).fill(card)))).rejects.toThrow();
  await expect(
    set.save(startSession([{ ...card, senses: [] }])),
  ).rejects.toThrow();
  fill();
  await expect(set.save(session())).rejects.toThrow();
  expect(rows.size).toBe(0);
});

it("allows clearing a damaged set without ever grading it", async () => {
  const { open, rows } = fixture();
  const set = open();
  await set.save(session());
  const [key, row] = [...rows.entries()][0];
  rows.set(key, { ...(row as object), cards: [null] });
  const saved = await set.read();
  expect(saved?.count).toBe(0);
  await expect(set.take(saved!.id)).rejects.toThrow();
  expect(rows.size).toBe(1);
  await set.take(saved!.id, true);
  expect(rows.size).toBe(0);
});
