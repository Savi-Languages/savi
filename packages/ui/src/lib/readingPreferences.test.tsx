// @vitest-environment jsdom
import {
  cleanup,
  renderHook,
  waitFor,
  act,
  configure,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api } from "./instances";
import { readingAccountScope } from "./readingRepository";
import { useReadingPreferences } from "./readingPreferences";

configure({ asyncUtilTimeout: 10_000 });

beforeEach(() => {
  localStorage.clear();
  api.setToken("dev:translation-preference-qa");
  vi.spyOn(api, "getSettings").mockResolvedValue({ settings: {} });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it(
  "defaults sentence translations on " + "for new and legacy preferences",
  async () => {
    const scope = readingAccountScope();
    localStorage.setItem(
      `savi.reading.preferences:${scope}`,
      JSON.stringify({ value: { furigana: false }, updatedAtMs: 1 }),
    );
    const { result } = renderHook(() => useReadingPreferences(scope));
    expect(result.current.preferences.sentenceTranslation).toBe(true);
    expect(result.current.preferences.furigana).toBe(false);
    await waitFor(() => expect(api.getSettings).toHaveBeenCalled());
  },
);

it("retains an explicit off choice after save and remount", async () => {
  vi.spyOn(api, "putSetting").mockImplementation(
    async (_, value, updatedAtMs) => ({ value, updatedAtMs, version: 1 }),
  );
  const scope = readingAccountScope();
  const first = renderHook(() => useReadingPreferences(scope));
  act(() => first.result.current.update({ sentenceTranslation: false }));
  await waitFor(() =>
    expect(api.putSetting).toHaveBeenCalledWith(
      "readingPreferences",
      expect.objectContaining({ sentenceTranslation: false }),
      expect.any(Number),
    ),
  );
  first.unmount();
  const second = renderHook(() => useReadingPreferences(scope));
  expect(second.result.current.preferences.sentenceTranslation).toBe(false);
});

it("honors the synced account preference", async () => {
  vi.mocked(api.getSettings).mockResolvedValue({
    settings: {
      readingPreferences: {
        value: { sentenceTranslation: false },
        updatedAtMs: 10,
        version: 1,
      },
    },
  });
  const { result } = renderHook(() =>
    useReadingPreferences(readingAccountScope()),
  );
  await waitFor(() =>
    expect(result.current.preferences.sentenceTranslation).toBe(false),
  );
});
