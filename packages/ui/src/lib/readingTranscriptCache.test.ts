import { expect, it, vi } from "vitest";
import { api } from "./instances";
import { ReadingRepository, type ReadingCache } from "./readingRepository";
import type { ReadingRecord } from "./reading";
import { emptyReadingProgress } from "./reading";

it("reads matching transcripts and discovers unindexed books", async () => {
  const previous = api.token;
  api.setToken("dev:transcript-test");
  try {
    const rows = new Map<string, unknown>();
    const cache: ReadingCache = {
      async get<T>(key: string) {
        return rows.get(key) as T | undefined;
      },
      async put(key, value) {
        rows.set(key, value);
      },
      async keys(prefix) {
        return [...rows.keys()].filter((key) => key.startsWith(prefix)).sort();
      },
      async all<T>(prefix: string) {
        return [...rows]
          .filter(([key]) => key.startsWith(prefix))
          .map(([, value]) => value as T);
      },
    };
    const get = vi.spyOn(cache, "get");
    const all = vi.spyOn(cache, "all");
    const repository = new ReadingRepository(undefined, cache);
    const prefix = "account:" + repository.scope + ":book:";
    const hash = "a".repeat(64);
    function add(
      id: string,
      episodeKey: string,
      digest: string,
      timestamp: number,
    ) {
      const record: ReadingRecord = {
        document: {
          id,
          title: id,
          author: "",
          lang: "ja",
          sentences: [{ text: id }],
          source: {
            kind: "episode",
            episodeId: id,
            episodeKey,
            captureId: null,
            showKey: "show",
            showTitle: "Show",
            transcriptHash: hash,
            sidecarHash: digest,
            audioMd5: null,
            adapterVersion: 1,
            transcriptScope: "raw-track",
            audioCoverage: "none",
          },
        },
        progress: emptyReadingProgress(),
        version: 1,
        updatedAtMs: timestamp,
      };
      rows.set(prefix + id, { record, pending: false });
    }
    add("first", "current", hash, 1);
    add("second", "current", hash, 2);
    add("same-digest", "other", hash, 10);
    add("unrelated", "other", "b".repeat(64), 15);
    const lookup = () => repository.cachedEpisodeTranscript("current", hash);
    expect(await lookup()).toEqual([{ text: "second" }]);
    get.mockClear();
    all.mockClear();
    add("old-client-addition", "current", hash, 3);
    expect(await lookup()).toEqual([{ text: "old-client-addition" }]);
    expect(get).not.toHaveBeenCalledWith(prefix + "unrelated");
    expect(get).not.toHaveBeenCalledWith(prefix + "same-digest");
    expect(all).not.toHaveBeenCalledWith(prefix);
    rows.delete(prefix + "old-client-addition");
    expect(await lookup()).toEqual([{ text: "second" }]);
    api.setToken("dev:other-learner");
    expect(await lookup()).toBeUndefined();
  } finally {
    api.setToken(previous ?? "");
  }
});
