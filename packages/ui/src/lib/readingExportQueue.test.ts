import { exportReadingAnki } from "./readingAnkiExport";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ReadingAnkiQueue, subscribeReadingExports } from "./readingLocalTools";
import { ReadingRepository, readingAccountScope } from "./readingRepository";
import { readingReviewItem } from "./readingStudy";
import { readingSample } from "./readingSample";
import { api, daemonApi } from "./instances";
beforeEach(() => api.setToken("dev:queue-test"));
function setup(scope = readingAccountScope()) {
  const values = new Map<string, unknown>();
  const cache = {
    get: async <T>(key: string) => values.get(key) as T | undefined,
    put: async <T>(key: string, value: T) => {
      values.set(key, value);
    },
    all: async <T>() => [] as T[],
  };
  return new ReadingAnkiQueue(new ReadingRepository(scope, cache));
}
const item = () =>
  readingReviewItem(readingSample(), 0, { text: "雨", lemma: "雨" });
afterEach(() => vi.restoreAllMocks());
it(
  "removes a pending export, rejects a stale send, and restores its " +
    "original audio for retry",
  async () => {
    const queue = setup();
    const card = await queue.prepare(
      item(),
      "My deck",
      "word",
      "original-audio",
    );
    const removed = await queue.remove(card.key);
    expect(await queue.list()).toHaveLength(0);
    await expect(queue.send(card)).rejects.toThrow(/removed/);
    await queue.restore(removed!);
    expect((await queue.list())[0].body.audioBase64).toBe("original-audio");
  },
);
it(
  "re-reads completed notes under the shared lock and never removes sent " +
    "receipts",
  async () => {
    const queue = setup();
    const card = await queue.prepare(item(), "My deck", "word");
    vi.spyOn(daemonApi, "hasBaseUrl", "get").mockReturnValue(true);
    const send = vi
      .spyOn(daemonApi, "fetchRaw")
      .mockImplementation(
        async () =>
          new Response(JSON.stringify({ noteId: 123 }), { status: 200 }),
      );
    expect((await queue.send(card)).noteId).toBe(123);
    expect((await queue.send(card)).noteId).toBe(123);
    expect(send).toHaveBeenCalledTimes(1);
    await expect(queue.remove(card.key)).rejects.toThrow(/already exported/);
  },
);
it("blocks queue access and mutation after switching accounts", async () => {
  const queue = setup("different-account");
  await expect(queue.list()).rejects.toThrow(/Account changed/);
  await expect(queue.prepare(item(), "deck", "word")).rejects.toThrow(
    /Account changed/,
  );
});

it(
  "updates a pending card's audio choice " +
    "without adding another queue entry",
  async () => {
    const queue = setup();
    await queue.prepare(item(), "deck", "word");
    await queue.prepare(item(), "deck", "word", "audio", "あめ");
    expect(await queue.list()).toHaveLength(1);
    expect((await queue.list())[0].body).toMatchObject({
      audioBase64: "audio",
      reading: "あめ",
    });
    await queue.prepare(item(), "deck", "word");
    expect((await queue.list())[0].body.audioBase64).toBeUndefined();
  },
);
it(
  "keeps successful writes successful " + "when a view listener throws",
  async () => {
    const queue = setup(),
      observed = vi.fn();
    const stopBad = subscribeReadingExports(() => {
      throw Error("view failed");
    });
    const stopGood = subscribeReadingExports(observed);
    try {
      await queue.prepare(item(), "deck", "word");
      expect(await queue.list()).toHaveLength(1);
      expect(observed).toHaveBeenCalledTimes(1);
    } finally {
      stopBad();
      stopGood();
    }
  },
);

it.each([false, true])(
  "reports unchanged audio on an existing note (lost response %s)",
  async (lost) => {
    const queue = setup();
    vi.spyOn(daemonApi, "hasBaseUrl", "get").mockReturnValue(true);
    const send = vi.spyOn(daemonApi, "fetchRaw");
    if (lost) send.mockRejectedValueOnce(Error("lost response"));
    send.mockImplementation(async () =>
      Response.json({ noteId: 7, alreadyExported: lost }),
    );
    const input = {
      repository: queue.repository,
      item: item(),
      deck: "Deck",
      cardType: "word" as const,
      dictionary: null,
      sourceTitle: "Test",
    };
    if (lost) await expect(exportReadingAnki(input)).rejects.toThrow();
    else await exportReadingAnki(input);
    const result = await exportReadingAnki({ ...input, audioBase64: "wav" });
    expect(result).toContain("audio are unchanged");
    expect(send).toHaveBeenCalledTimes(lost ? 2 : 1);
  },
);
