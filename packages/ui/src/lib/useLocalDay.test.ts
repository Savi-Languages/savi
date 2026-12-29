// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import * as dates from "./localDays";
import { useLocalDay } from "./useLocalDay";

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it("rolls over once when the first hour of a day is skipped", () => {
  const first = Date.parse("2026-09-06T04:00Z");
  const tomorrow = Date.parse("2026-09-07T03:00Z");
  vi.useFakeTimers();
  vi.setSystemTime(first - 1000);
  const zone = vi.spyOn(dates, "currentTimeZone");
  zone.mockReturnValue("America/Santiago");
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  const { result, unmount } = renderHook(useLocalDay);
  try {
    expect(result.current.start).toBe(Date.parse("2026-09-05T04:00Z"));
    act(() => vi.advanceTimersByTime(1000));
    expect(result.current.start).toBe(first);
    zone.mockClear();
    act(() => vi.advanceTimersByTime(100));
    expect(zone).not.toHaveBeenCalled();
    act(() => vi.advanceTimersToNextTimer());
    expect(Date.now()).toBe(tomorrow);
    expect(result.current.start).toBe(tomorrow);
  } finally {
    unmount();
  }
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
