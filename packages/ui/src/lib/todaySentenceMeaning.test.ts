import { beforeEach, expect, it, vi } from "vitest";
import { api } from "./instances";
import { todayScope } from "./todayReviewClient";
import {
  createTodaySentenceMeaningLoader,
  loadTodaySentenceMeaning,
} from "./todaySentenceMeaning";
type Translation = { text: string; truncated: boolean };

beforeEach(() => {
  vi.restoreAllMocks();
  api.setToken("dev:alice");
});
function cache() {
  const rows = new Map<string, string>();
  return {
    translation: vi.fn(async (...key: string[]) =>
      rows.get(JSON.stringify(key)),
    ),
    saveTranslation: vi.fn(
      async (
        source: string,
        target: string,
        sentence: string,
        value: string,
      ) => {
        rows.set(JSON.stringify([source, target, sentence]), value);
        return true;
      },
    ),
  };
}
it("translates the full source sentence once, then reuses its saved meaning across loaders", async () => {
  const saved = cache(),
    translate = vi
      .spyOn(api, "postJson")
      .mockResolvedValue({
        text: JSON.stringify({ translation: "I have to go home now." }),
        truncated: false,
      });
  const scope = todayScope(),
    load = createTodaySentenceMeaningLoader(scope, saved);
  expect(
    await Promise.all([
      load("ja", "もう帰らなきゃ。"),
      load("ja", "もう帰らなきゃ。"),
    ]),
  ).toEqual(["I have to go home now.", "I have to go home now."]);
  expect(translate).toHaveBeenCalledTimes(1);
  expect(translate.mock.calls[0][0]).toBe("/v2/ai/chat");
  expect(JSON.stringify(translate.mock.calls[0][1])).toContain(
    "もう帰らなきゃ。",
  );
  await createTodaySentenceMeaningLoader(scope, saved)(
    "ja",
    "もう帰らなきゃ。",
  );
  expect(translate).toHaveBeenCalledTimes(1);
  await load("ja", "彼は帰った。");
  expect(translate).toHaveBeenCalledTimes(2);
});
it("does not send a sentence under a different account after a slow cache read", async () => {
  const saved = cache();
  let done!: (value: undefined) => void;
  saved.translation.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        done = resolve;
      }),
  );
  const translate = vi.spyOn(api, "postJson");
  const request = createTodaySentenceMeaningLoader(todayScope(), saved)(
    "ja",
    "秘密。",
  );
  await vi.waitFor(() => expect(saved.translation).toHaveBeenCalled());
  api.setToken("dev:bob");
  done(undefined);
  await expect(request).rejects.toThrow("account changed");
  expect(translate).not.toHaveBeenCalled();
});
it("does not save a late translation after the account changes", async () => {
  const saved = cache();
  let done!: (value: Translation) => void;
  const translate = vi.spyOn(api, "postJson").mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        done = resolve;
      }),
  );
  const request = createTodaySentenceMeaningLoader(todayScope(), saved)(
    "ja",
    "秘密。",
  );
  await vi.waitFor(() => expect(translate).toHaveBeenCalled());
  api.setToken("dev:bob");
  done({ text: JSON.stringify({ translation: "Secret." }), truncated: false });
  await expect(request).rejects.toThrow("account changed");
  expect(saved.saveTranslation).not.toHaveBeenCalled();
});
it("keeps English source sentences as-is and never translates a missing sentence", async () => {
  const translate = vi.spyOn(api, "postJson"),
    load = createTodaySentenceMeaningLoader(todayScope(), cache());
  expect(await load("en-US", "Time to go home.")).toBe("Time to go home.");
  await expect(load("ja", "  ")).rejects.toThrow("sentence");
  expect(translate).not.toHaveBeenCalled();
});
it("rejects asynchronously when signed out before a new loader is created", async () => {
  const scope = todayScope();
  api.setToken("");
  let request: ReturnType<typeof loadTodaySentenceMeaning> | undefined;
  expect(() => {
    request = loadTodaySentenceMeaning(scope, "ja", "帰る。");
  }).not.toThrow();
  await expect(request).rejects.toThrow("account changed");
});

it("separates contexts and rejects incomplete translations before caching", async () => {
  const saved = cache(),
    request = vi
      .spyOn(api, "postJson")
      .mockResolvedValue({
        text: JSON.stringify({ translation: "Translation." }),
        truncated: false,
      });
  const load = createTodaySentenceMeaningLoader(todayScope(), saved);
  await load("ja", "そうです。", "Context A");
  await load("ja", "そうです。", "Context B");
  expect(request).toHaveBeenCalledTimes(2);
  expect(JSON.stringify(request.mock.calls[0][1])).toContain("Context A");
  request.mockResolvedValueOnce({ text: "Cut off", truncated: true });
  await expect(load("ja", "別の文。", "Context C")).rejects.toThrow(
    "incomplete",
  );
  expect(saved.saveTranslation).toHaveBeenCalledTimes(2);
});

it("uses matched platform English without invoking generation", async () => {
  const english = await import("./episodeEnglish");
  const cue = { startMs: 1000, endMs: 3000, text: "帰ろう。" };
  vi.spyOn(english, "loadEpisodeEnglishSource").mockResolvedValue({
    scope: "full",
    cues: [cue],
    english: {
      version: 1,
      provider: "netflix",
      sourceId: "netflix:123",
      trackId: "en",
      language: "en",
      sourceCues: [cue],
      cues: [{ ...cue, text: "Let's go home." }],
    },
  });
  const generate = vi.spyOn(api, "postJson");
  const result = await loadTodaySentenceMeaning(todayScope(), "ja", cue.text, {
    episode: { id: "Test", source: "daemon", captureId: "netflix_123" },
    sourceStartMs: 1000,
  } as any);
  expect(result).toEqual({
    text: "Let's go home.",
    source: "platform",
    contextual: true,
  });
  expect(generate).not.toHaveBeenCalled();
});

it("rejects classifier output and retries once before saving a valid translation", async () => {
  const saved = cache();
  const request = vi
    .spyOn(api, "postJson")
    .mockResolvedValueOnce({
      text: "User Safety: safe",
      model: "unexpected-classifier",
    })
    .mockResolvedValueOnce({
      text: JSON.stringify({ translation: "Wait a moment." }),
    });
  expect(
    await createTodaySentenceMeaningLoader(todayScope(), saved)(
      "ja",
      "ちょっと待って。",
    ),
  ).toBe("Wait a moment.");
  expect(
    request.mock.calls.map((c) => (c[1] as { profile: string }).profile),
  ).toEqual(["fast", "quality"]);
  expect(saved.saveTranslation).toHaveBeenCalledTimes(1);
  expect(saved.saveTranslation.mock.calls[0][3]).toBe("Wait a moment.");
});
it("does not cache malformed or disguised classification responses", async () => {
  const saved = cache();
  const request = vi
    .spyOn(api, "postJson")
    .mockResolvedValueOnce({
      text: JSON.stringify({ translation: "User Safety: safe" }),
    })
    .mockResolvedValueOnce({ text: JSON.stringify({ safety: "safe" }) });
  await expect(
    createTodaySentenceMeaningLoader(todayScope(), saved)("ja", "待って。"),
  ).rejects.toThrow("incomplete");
  expect(request).toHaveBeenCalledTimes(2);
  expect(saved.saveTranslation).not.toHaveBeenCalled();
});
