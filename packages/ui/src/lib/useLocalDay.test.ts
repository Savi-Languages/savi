// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useLocalDay } from "./useLocalDay";

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it("changes the report date at midnight and after a sleeping tab wakes", () => {
  const midnight = new Date(2026, 11, 7).getTime();
  vi.useFakeTimers();
  vi.setSystemTime(midnight - 2000);
  const visibility = vi.spyOn(document, "visibilityState", "get");
  visibility.mockReturnValue("visible");
  const { result, unmount } = renderHook(useLocalDay);
  try {
    expect(result.current.start).toBe(new Date(2026, 11, 6).getTime());
    act(() => vi.advanceTimersByTime(2000));
    expect(result.current.start).toBe(midnight);
    visibility.mockReturnValue("hidden");
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    vi.setSystemTime(new Date(2026, 11, 9, 9));
    visibility.mockReturnValue("visible");
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(result.current.start).toBe(new Date(2026, 11, 9).getTime());
  } finally {
    unmount();
  }
});
