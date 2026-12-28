import { expect, it, vi } from "vitest";
import { ImmersionInbox } from "./immersionInbox";
import type { ReadingCache } from "./readingRepository";

function fixture() {
  const rows = new Map<string, unknown>();
  const cache = {
    async putMany(batch: ReadonlyArray<readonly [string, unknown]>) {
      for (const [k, v] of batch) rows.set(k, v);
    },
    async put(k, v) {
      rows.set(k, v);
    },
    async get<T>(k: string) {
      return rows.get(k) as T | undefined;
    },
    async delete(k) {
      rows.delete(k);
    },
    async all<T>(prefix: string) {
      return [...rows]
        .filter(([k]) => k.startsWith(prefix))
        .map(([, v]) => v as T);
    },
  } satisfies ReadingCache;
  let current = "a";
  return {
    inbox: (owner = "a") => new ImmersionInbox(cache, owner, () => current),
    switchAccount() {
      current = "b";
    },
    rows,
    cache,
  };
}
it("deduplicates inert links and removes drafts", async () => {
  const { inbox, rows } = fixture();
  const link = new File(["https://example.test/video"], "Link.txt");
  const first = await inbox().add(link);
  expect(first.kind).toBe("Link");
  expect(await inbox().add(link)).toEqual(first);
  expect(await inbox().list()).toEqual([first]);
  expect(await (await inbox().file(first.id)).text()).toBe(await link.text());
  rows.set("account:a:import-draft:inbox-" + first.id, { local: true });
  await inbox().remove(first.id);
  expect(rows.size).toBe(0);
});
it("separates owners and rejects late reads", async () => {
  const { inbox, switchAccount } = fixture();
  const file = new File(["一日"], "Shared.txt");
  const first = await inbox().add(file);
  const read = inbox().file(first.id);
  switchAccount();
  await expect(read).rejects.toThrow(/Account/);
  await expect(inbox().list()).rejects.toThrow(/Account/);
  expect(await inbox("b").list()).toEqual([]);
  expect((await inbox("b").add(file)).id).not.toBe(first.id);
});
it("retries interrupted storage without a half-written item", async () => {
  const { inbox, cache } = fixture();
  const pdf = new File(["%PDF-1.6"], "Book.pdf");
  vi.spyOn(cache, "putMany").mockRejectedValueOnce(Error("full"));
  await expect(inbox().add(pdf)).rejects.toThrow("full");
  expect(await inbox().list()).toEqual([]);
  expect((await inbox().add(pdf)).kind).toBe("PDF");
});
it("bounds file reads and checks signatures", async () => {
  const { inbox } = fixture();
  const read = vi.fn();
  await expect(
    inbox().add({
      name: "long.mp3",
      size: 40 * 1048576,
      arrayBuffer: read,
    } as unknown as File),
  ).rejects.toThrow(/exceeds/);
  expect(read).not.toHaveBeenCalled();
  await expect(
    inbox().add(new File(["not a PDF"], "bad.pdf")),
  ).rejects.toThrow();
  await expect(inbox().add(new File([""], "empty.txt"))).rejects.toThrow();
  for (const [name, bytes, kind] of [
    ["text.vtt", "WEBVTT", "Subtitles"],
    ["clip.wav", "RIFF0000WAVE", "Audio"],
    ["clip.m4a", "0000ftyp", "Audio"],
    ["note.md", "夕暮れ", "Text"],
    [
      "shot.png",
      new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
      "Screenshot",
    ],
  ] as const) {
    expect((await inbox().add(new File([bytes], name))).kind).toBe(kind);
  }
});
