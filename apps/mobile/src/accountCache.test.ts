import { Preferences } from "@capacitor/preferences";
import { expect, it, vi } from "vitest";
import { selectAccountCache } from "./accountCache";

const prefs = vi.hoisted(() => new Map<string, string>());
vi.mock("@capacitor/preferences", () => ({
  Preferences: {
    get: async ({ key }: { key: string }) => ({ value: prefs.get(key) }),
    set: vi.fn(async ({ key, value }: { key: string; value: string }) => {
      prefs.set(key, value);
    }),
  },
}));

it.each([1, 2, 3])("recovers after cache write %i fails", async (at) => {
  prefs.clear();
  prefs.set("active-cache-owner", "A");
  prefs.set("ui-cache:B", JSON.stringify({ "savi.progress": "B" }));
  const storage = { "savi.progress": "A" };
  Object.defineProperties(storage, {
    getItem: { value: (k: string) => Reflect.get(storage, k) },
    removeItem: { value: (k: string) => Reflect.deleteProperty(storage, k) },
    setItem: {
      value: (k: string, v: string) => Reflect.set(storage, k, v),
    },
  });
  vi.stubGlobal("localStorage", storage);
  try {
    const set = vi.mocked(Preferences.set);
    const write = set.getMockImplementation()!;
    for (let i = 1; i < at; i++) set.mockImplementationOnce(write);
    set.mockRejectedValueOnce(Error("interrupted"));
    await expect(selectAccountCache("B")).rejects.toThrow("interrupted");
    await selectAccountCache("B");
    expect(storage["savi.progress"]).toBe("B");
    await selectAccountCache("A");
    expect(storage["savi.progress"]).toBe("A");
    await selectAccountCache("B");
    expect(storage["savi.progress"]).toBe("B");
  } finally {
    vi.unstubAllGlobals();
  }
});
