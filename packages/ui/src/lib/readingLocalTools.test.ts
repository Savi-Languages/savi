import { it, expect } from "vitest";
import { encodeReadingWav } from "./readingLocalTools";
it("encodes bounded original PCM samples as a playable mono WAV", () => {
  const bytes = encodeReadingWav(new Float32Array([-2, -1, 0, 0.5, 1, 2]));
  const v = new DataView(bytes.buffer);
  expect(new TextDecoder().decode(bytes.slice(0, 4))).toBe("RIFF");
  expect(v.getUint32(4, true)).toBe(bytes.length - 8);
  expect(v.getUint16(22, true)).toBe(1);
  expect(v.getUint32(24, true)).toBe(16000);
  expect(v.getInt16(44, true)).toBe(-32767);
  expect(v.getInt16(50, true)).toBe(16384);
  expect(v.getUint32(40, true)).toBe(12);
});

it(
  "keeps concurrent exports and treats a different destination deck as a " +
    "new export",
  async () => {
    const { ReadingRepository, readingAccountScope } =
      await import("./readingRepository");
    const { ReadingAnkiQueue } = await import("./readingLocalTools");
    const { readingReviewItem } = await import("./readingStudy");
    const { readingSample } = await import("./readingSample");
    const values = new Map<string, unknown>();
    const cache = {
      get: async <T>(k: string) => values.get(k) as T | undefined,
      put: async <T>(k: string, v: T) => {
        values.set(k, v);
      },
      all: async <T>() => [] as T[],
    };
    const { api } = await import("./instances");
    api.setToken("dev:queue-test");
    const queue = new ReadingAnkiQueue(
      new ReadingRepository(readingAccountScope(), cache),
    );
    const item = readingReviewItem(readingSample(), 0, {
      text: "雨",
      lemma: "雨",
    });
    const [a, b] = await Promise.all([
      queue.prepare(item, "Reading", "word"),
      queue.prepare(item, "Reading::Later", "word"),
    ]);
    expect(a.key).not.toBe(b.key);
    expect(await queue.list()).toHaveLength(2);
  },
);
