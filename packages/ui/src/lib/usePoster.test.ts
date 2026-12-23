// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { api } from "./instances";
import { resetPosterCache, usePoster } from "./usePoster";

vi.mock("./instances", () => ({ api: { showPoster: vi.fn() } }));

afterEach(() => {
  resetPosterCache();
  vi.resetAllMocks();
});

it("hides stale posters during a new or disabled lookup", async () => {
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  vi.mocked(api.showPoster).mockImplementation(async (key) => {
    if (key === "B") await pending;
    return {
      posterUrl: key,
      backdropUrl: null,
      title: null,
      year: null,
      tmdbId: null,
    };
  });
  const { result, rerender } = renderHook(
    (key: string) => usePoster(key, "Synthetic", !!key),
    { initialProps: "A" },
  );
  await waitFor(() => expect(result.current?.posterUrl).toBe("A"));
  rerender("B");
  expect(result.current).toBeNull();
  rerender("");
  expect(result.current).toBeNull();
  rerender("C");
  await waitFor(() => expect(result.current?.posterUrl).toBe("C"));
  await act(async () => {
    finish();
    await pending;
  });
  expect(result.current?.posterUrl).toBe("C");
});
