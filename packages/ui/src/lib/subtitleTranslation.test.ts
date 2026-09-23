import { describe, expect, it, vi } from "vitest";
import { SubtitleTranslationLoader } from "./subtitleTranslation";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((ok, fail) => {
    resolve = ok;
    reject = fail;
  });
  return { promise, resolve, reject };
}

describe("SubtitleTranslationLoader", () => {
  it("returns a saved translation without calling the network", async () => {
    const cache = {
      translation: vi.fn().mockResolvedValue("It is raining."),
      saveTranslation: vi.fn(),
    };
    const translate = vi.fn();
    const loader = new SubtitleTranslationLoader(cache, translate);

    await expect(loader.load("ja", "en", "雨です。")).resolves.toBe("It is raining.");
    expect(translate).not.toHaveBeenCalled();
  });

  it("deduplicates matching requests and caches the successful result", async () => {
    const cache = {
      translation: vi.fn().mockResolvedValue(undefined),
      saveTranslation: vi.fn().mockResolvedValue(true),
    };
    const translate = vi.fn().mockResolvedValue({ text: "It is raining." });
    const loader = new SubtitleTranslationLoader(cache, translate);

    const first = loader.load("ja", "en", "雨です。");
    const second = loader.load("ja", "en", "雨です。");
    await expect(Promise.all([first, second])).resolves.toEqual([
      "It is raining.",
      "It is raining.",
    ]);
    expect(translate).toHaveBeenCalledTimes(1);
    expect(cache.saveTranslation).toHaveBeenCalledWith(
      "ja",
      "en",
      "雨です。",
      "It is raining.",
    );
  });

  it("limits simultaneous network translations and continues after failure", async () => {
    const cache = {
      translation: vi.fn().mockResolvedValue(undefined),
      saveTranslation: vi.fn().mockResolvedValue(true),
    };
    const calls = [deferred<{ text: string }>(), deferred<{ text: string }>(), deferred<{ text: string }>()];
    let active = 0;
    let peak = 0;
    const translate = vi.fn((_text: string) => {
      const call = calls[translate.mock.calls.length - 1];
      active += 1;
      peak = Math.max(peak, active);
      return call.promise.finally(() => {
        active -= 1;
      });
    });
    const loader = new SubtitleTranslationLoader(cache, translate, 2);

    const one = loader.load("ja", "en", "一");
    const two = loader.load("ja", "en", "二");
    const three = loader.load("ja", "en", "三");
    await vi.waitFor(() => expect(translate).toHaveBeenCalledTimes(2));
    calls[0].reject(Error("provider unavailable"));
    await expect(one).rejects.toThrow("provider unavailable");
    await vi.waitFor(() => expect(translate).toHaveBeenCalledTimes(3));
    calls[1].resolve({ text: "two" });
    calls[2].resolve({ text: "three" });

    await expect(Promise.all([two, three])).resolves.toEqual(["two", "three"]);
    expect(peak).toBe(2);
  });

  it("rejects an empty provider response instead of caching it", async () => {
    const cache = {
      translation: vi.fn().mockResolvedValue(undefined),
      saveTranslation: vi.fn(),
    };
    const loader = new SubtitleTranslationLoader(
      cache,
      vi.fn().mockResolvedValue({ text: "   " }),
    );

    await expect(loader.load("ja", "en", "雨です。")).rejects.toThrow(
      "No translation returned",
    );
    expect(cache.saveTranslation).not.toHaveBeenCalled();
  });
});
