// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useSubtitleReviewPreferences } from "./useSubtitleReviewPreferences";

const api = vi.hoisted(() => ({
  token: "first",
  getSettings: vi.fn(),
  putSetting: vi.fn(),
}));

vi.mock("./instances", () => ({ api }));
vi.mock("./accountSubject", () => ({
  optionalAccountSubject: (token: string) => token,
}));

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  api.token = "first";
});

it("keeps admission limits across both settings entry points", async () => {
  api.getSettings.mockResolvedValue({
    settings: {
      saviDailyAdmissions: { value: 20 },
      saviAutoAdmit: { value: true },
    },
  });
  const sheet = renderHook(() => useSubtitleReviewPreferences());
  await waitFor(() => expect(sheet.result.current.disabled).toBe(false));
  expect(api.getSettings).toHaveBeenLastCalledWith("subtitleReview", {
    fresh: true,
  });
  expect(sheet.result.current.values.saviDailyAdmissions).toBe(20);

  const episode = renderHook(
    ({ enabled }) => useSubtitleReviewPreferences({ episode: true, enabled }),
    { initialProps: { enabled: false } },
  );
  expect(api.getSettings).toHaveBeenCalledTimes(1);
  episode.rerender({ enabled: true });
  await waitFor(() => expect(episode.result.current.disabled).toBe(false));
  expect(api.getSettings).toHaveBeenLastCalledWith();
  expect(episode.result.current.values.saviAutoAdmit).toBe(true);
});

it("discards another account’s response and blocks writes for it", async () => {
  api.getSettings.mockResolvedValue({ settings: {} });
  let complete!: (row: { value: boolean }) => void;
  api.putSetting.mockImplementation(
    () => new Promise((resolve) => (complete = resolve)),
  );

  const { result } = renderHook(() => useSubtitleReviewPreferences());
  await waitFor(() => expect(result.current.disabled).toBe(false));
  await act(async () => {
    const save = result.current.save("saviSavePausedHovers", true);
    api.token = "second";
    complete({ value: true });
    await save;
    await result.current.save("saviAutoAdmit", true);
  });
  expect(result.current.values.saviSavePausedHovers).toBe(false);
  expect(result.current.values.saviAutoAdmit).toBe(false);
  expect(api.putSetting).toHaveBeenCalledTimes(1);
});
