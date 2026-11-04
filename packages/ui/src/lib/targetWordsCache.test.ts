import { describe, expect, it } from "vitest";
import {
  readTargetWordsCache,
  targetWordsCacheKey,
  writeTargetWordsCache,
} from "./targetWordsCache";

function memoryStorage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() {
      return values.size;
    },
    clear: () => values.clear(),
    getItem: (key) => values.get(key) ?? null,
    key: (index) => [...values.keys()][index] ?? null,
    removeItem: (key) => values.delete(key),
    setItem: (key, value) => values.set(key, value),
  };
}

const identity = {
  mediaType: "tv" as const,
  tmdbId: 1,
  season: 1,
  episode: 2,
  title: "Show",
};
const response = {
  profileHash: "profile-a",
  deckVersion: "deck-a",
  source: "rules" as const,
  generatedAtMs: 1,
  retryAfterMs: null,
  timing: "approximate-provider-cues" as const,
  targets: [],
};

describe("target words cache", () => {
  it("is isolated by account, language, and episode", () => {
    expect(targetWordsCacheKey("one", identity, "ja")).not.toBe(
      targetWordsCacheKey("two", identity, "ja"),
    );
    expect(targetWordsCacheKey("one", identity, "ja")).not.toBe(
      targetWordsCacheKey("one", identity, "en"),
    );
  });

  it("returns a saved response for an immediate render", () => {
    const local = memoryStorage();
    writeTargetWordsCache("one", identity, "ja", response, local);
    expect(
      readTargetWordsCache("one", identity, "ja", local)?.response,
    ).toEqual(response);
  });

  it("ignores malformed persisted data", () => {
    const local = memoryStorage();
    local.setItem(targetWordsCacheKey("one", identity, "ja"), "not json");
    expect(readTargetWordsCache("one", identity, "ja", local)).toBeNull();
  });
});
