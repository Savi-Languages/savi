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
it("keeps the exact selection and its source local", async () => {
  const { inbox, switchAccount } = fixture();
  const store = inbox();
  const url = "https://en.wikipedia.org/wiki/Synthetic";
  const text = "  空の色\n" + "春".repeat(810) + "。 ";
  const first = await store.addArticle(text, url);
  expect(first.articleSource).toBe(url);
  expect(first.shareKey).toBeUndefined();
  expect(await store.addArticle(text, url)).toEqual(first);
  expect((await store.addArticle(text, url + "_Moon")).id).not.toBe(first.id);
  expect((await store.add(new File([text], "Article.txt"))).id).not.toBe(
    first.id,
  );
  expect(await (await store.file(first.id)).text()).toBe(text);
  await expect(
    store.setTransfer(
      first.id,
      { state: "queued", connection: "test" },
      vi.fn(),
    ),
  ).rejects.toThrow(/local/);
  expect(await store.list()).toHaveLength(3);
  await store.remove(first.id);
  expect(await store.hasFile(first.id)).toBe(false);
  const pending = store.addArticle(text, url);
  switchAccount();
  await expect(pending).rejects.toThrow(/Account/);
  expect(await inbox("b").list()).toEqual([]);
});

it("rejects excluded or empty selections without writing history", async () => {
  const { inbox, rows } = fixture();
  const source = "https://ja.wikipedia.org/wiki/空";
  await expect(inbox().addArticle("no", source + "?q=test")).rejects.toThrow();
  await expect(inbox().addArticle("  ", source)).rejects.toThrow();
  await expect(inbox().addArticle("x".repeat(4097), source)).rejects.toThrow();
  expect(rows.size).toBe(0);
});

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
it("keeps the capture time and title on retry and repair", async () => {
  const { inbox, rows } = fixture();
  const captured = 1700000000123;
  const file = new File(["夕暮れ"], "Original.txt");
  const retry = new File(["夕暮れ"], "Later.txt");
  const item = await inbox().add(file, captured);
  expect(item.at).toBe(captured);
  expect(await inbox().add(retry, captured + 5000)).toEqual(item);
  rows.delete("account:a:inbox:data:" + item.id);
  expect(await inbox().add(retry)).toEqual(item);
  expect((await inbox().file(item.id)).name).toBe("Original.txt");
  const other = await inbox().add(new File(["Other"], "Other.txt"));
  expect(await inbox().list()).toEqual([other, item]);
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
it("repairs a missing file on re-share and keeps the draft", async () => {
  const { inbox, rows } = fixture();
  const file = new File(["夕暮れ"], "Note.txt");
  const first = await inbox().add(file);
  const draft = "account:a:import-draft:inbox-" + first.id;
  rows.set(draft, { text: "edited" });
  rows.delete("account:a:inbox:data:" + first.id);
  await expect(inbox().file(first.id)).rejects.toThrow(/missing/);
  const retried = await inbox().add(file);
  expect(retried.id).toBe(first.id);
  expect((await inbox().list()).length).toBe(1);
  expect(await (await inbox().file(first.id)).text()).toBe("夕暮れ");
  expect(rows.get(draft)).toEqual({ text: "edited" });
});

it("removes the file, entry and draft atomically", async () => {
  const { inbox, rows, cache } = fixture();
  const file = new File(["local"], "Shared.txt");
  const item = await inbox().add(file);
  const draft = "account:a:import-draft:inbox-" + item.id;
  rows.set(draft, { text: "draft" });
  const remove = vi.fn(async (keys: readonly string[]) => {
    for (const key of keys) rows.delete(key);
  });
  remove.mockRejectedValueOnce(Error("interrupted"));
  Object.assign(cache, { deleteMany: remove });
  const single = vi.spyOn(cache, "delete");
  await expect(inbox().remove(item.id)).rejects.toThrow(/interrupted/);
  expect(single).not.toHaveBeenCalled();
  expect(await inbox().list()).toEqual([item]);
  expect(await (await inbox().file(item.id)).text()).toBe("local");
  expect(rows.get(draft)).toEqual({ text: "draft" });
  await inbox().remove(item.id);
  expect(rows.size).toBe(0);
});

it("stops a legacy multi-step deletion when the account changes", async () => {
  const { inbox, rows, cache, switchAccount } = fixture();
  const item = await inbox().add(new File(["local"], "Shared.txt"));
  const remove = vi
    .spyOn(cache, "delete")
    .mockImplementationOnce(async (key) => {
      rows.delete(key);
      switchAccount();
    });
  await expect(inbox().remove(item.id)).rejects.toThrow(/Account/);
  expect(remove).toHaveBeenCalledTimes(1);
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
