// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { api } from "../../lib/instances";
import {
  ZERO_BY_KIND,
  type EngagementReport,
  type EngagementBucket,
} from "../../lib/localDays";
import { useLocalDay } from "../../lib/useLocalDay";
import { clearPageSnapshots } from "../../lib/usePageSnapshot";
import { useEngagementReport } from "./useEngagementReport";

vi.mock("../../lib/useLocalDay", () => ({ useLocalDay: vi.fn() }));
const day = 86400000;
const today = Date.UTC(2026, 6, 15);
const date = (start = today, timeZone = "UTC") =>
  vi.mocked(useLocalDay).mockReturnValue({ timeZone, start });
const readings = (n: number, ms = 1200, start = today) =>
  Array.from({ length: n }, (_, i) => ({
    bucketStartMs: start - day * i,
    kind: "watch" as const,
    engagedMs: ms,
  }));
function result(buckets: EngagementBucket[]): EngagementReport {
  return {
    buckets,
    bucketMs: 900000,
    totals: {
      ...ZERO_BY_KIND,
      watchMs: buckets.reduce((sum, b) => sum + b.engagedMs, 0),
    },
    topSources: [],
  };
}
const report = () => useEngagementReport("ja", 7);
beforeEach(() => {
  clearPageSnapshots();
  api.setToken("dev:learner");
  date();
  vi.spyOn(api, "engagementStats");
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  api.setToken("");
  vi.restoreAllMocks();
  clearPageSnapshots();
});

it("retries stalled reads and ignores late replies", async () => {
  vi.useFakeTimers();
  let release!: (value: EngagementReport) => void;
  const stalled = new Promise<EngagementReport>((resolve) => {
    release = resolve;
  });
  const service = vi.mocked(api.engagementStats).mockReturnValue(stalled);
  const view = renderHook(report);
  expect(view.result.current.streakLabel).toBe("Loading…");
  await act(async () => {
    await vi.advanceTimersByTimeAsync(15001);
  });
  expect(view.result.current.streakLabel).toBe("Unavailable");
  expect(view.result.current.error).toBeTruthy();
  expect(service.mock.calls).toHaveLength(2);
  for (const [params] of service.mock.calls)
    expect(params.signal?.aborted).toBe(true);
  service.mockResolvedValue(result(readings(1)));
  await act(async () => view.result.current.retryReport());
  await act(async () => release(result(readings(7))));
  expect(view.result.current.streak).toBe(1);
  expect(view.result.current.windowTotal).toBe(1200);
});

it("keeps 90 days when older history times out", async () => {
  vi.useFakeTimers();
  vi.mocked(api.engagementStats).mockImplementation(async ({ fromMs }) => {
    if (fromMs < today - day * 89)
      return new Promise<EngagementReport>(() => {
        // This transport never replies.
      });
    return result(readings(90));
  });
  const view = renderHook(report);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(15001);
  });
  expect(view.result.current.streakLabel).toBe("90+ days");
  expect(view.result.current.history?.olderUnavailable).toBe(true);
  expect(view.result.current.streakDays).toHaveLength(90);
});

it("retains a longer cached streak with fresh recent days", async () => {
  const service = vi.mocked(api.engagementStats);
  service.mockResolvedValue(result(readings(103)));
  const original = renderHook(report);
  await waitFor(() => expect(original.result.current.streak).toBe(103));
  original.unmount();
  service.mockImplementation(async ({ fromMs }) => {
    if (fromMs < today - day * 89) throw Error("older unavailable");
    return result(readings(90, 3456));
  });
  const fresh = renderHook(report);
  await waitFor(() => {
    expect(fresh.result.current.history?.olderUnavailable).toBe(true);
  });
  expect(fresh.result.current.streakDays.at(-1)?.totalMs).toBe(3456);
  expect(fresh.result.current.streak).toBe(103);
  fresh.unmount();
  // A newly measured break in the visible 90 days takes precedence.
  service.mockResolvedValue(result(readings(3)));
  const shorter = renderHook(report);
  await waitFor(() => expect(shorter.result.current.streak).toBe(3));
  expect(shorter.result.current.history?.olderUnavailable).toBeFalsy();
});

it("discards late results after an account change", async () => {
  const service = vi.mocked(api.engagementStats);
  let release!: (value: EngagementReport) => void;
  const old = new Promise<EngagementReport>((resolve) => {
    release = resolve;
  });
  service.mockReturnValue(old);
  const view = renderHook(report);
  expect(view.result.current.history).toBeUndefined();
  api.setToken("dev:other");
  service.mockResolvedValue(result(readings(2)));
  view.rerender();
  await act(async () => release(result(readings(47))));
  await waitFor(() => expect(view.result.current.streak).toBe(2));
  expect(view.result.current.windowTotal).toBe(2400);
  expect(view.result.current.streakDays).toHaveLength(90);
});

it("refreshes a new zone even if its UTC bounds match", async () => {
  const service = vi.mocked(api.engagementStats);
  const start = today + 4 * 3600000;
  date(start, "America/New_York");
  service.mockResolvedValue(result(readings(2, 1200, start)));
  const view = renderHook(report);
  await waitFor(() => expect(view.result.current.streak).toBe(2));
  expect(view.result.current.windowTotal).toBe(2400);
  date(start, "America/Detroit");
  service.mockResolvedValue(result(readings(1, 65000, start)));
  view.rerender();
  await waitFor(() => expect(view.result.current.streak).toBe(1));
  expect(view.result.current.windowTotal).toBe(65000);
});

it("does not carry an older count across days or languages", async () => {
  const service = vi.mocked(api.engagementStats);
  service.mockResolvedValue(result(readings(103)));
  const view = renderHook((lang) => useEngagementReport(lang, 7), {
    initialProps: "ja",
  });
  await waitFor(() => expect(view.result.current.streak).toBe(103));
  service.mockImplementation(async ({ fromMs, toMs }) => {
    if (toMs - fromMs > day * 100) throw Error("offline");
    return result(readings(90, 1200, toMs - day));
  });
  view.rerender("es");
  await waitFor(() => expect(view.result.current.streakLabel).toBe("90+ days"));
  date(today + day);
  view.rerender("ja");
  await waitFor(() => expect(view.result.current.streakLabel).toBe("90+ days"));
  expect(view.result.current.streakDays.at(-1)?.day).toBe("2026-07-16");
});

it("coalesces retries while a history read is pending", async () => {
  const service = vi.mocked(api.engagementStats);
  service.mockRejectedValue(Error("offline"));
  const view = renderHook(report);
  await waitFor(() =>
    expect(view.result.current.streakLabel).toBe("Unavailable"),
  );
  service.mockClear();
  let release!: (value: EngagementReport) => void;
  service.mockReturnValue(
    new Promise<EngagementReport>((resolve) => {
      release = resolve;
    }),
  );
  act(() => view.result.current.retryStreak());
  expect(view.result.current.checking).toBe(true);
  act(() => view.result.current.retryStreak());
  expect(service).toHaveBeenCalledTimes(1);
  await act(async () => release(result(readings(3))));
  expect(view.result.current.streakLabel).toBe("3 days");
  expect(view.result.current.checking).toBe(false);
  expect(view.result.current.error).toBeTruthy();
});

it("retries only the failed requests", async () => {
  const service = vi.mocked(api.engagementStats);
  service.mockRejectedValue(Error("offline"));
  const view = renderHook(report);
  await waitFor(() => expect(view.result.current.error).toBeTruthy());
  expect(view.result.current.streakLabel).toBe("Unavailable");
  service.mockResolvedValue(result(readings(2)));
  act(() => view.result.current.retryReport());
  await waitFor(() => expect(view.result.current.windowTotal).toBe(2400));
  expect(view.result.current.streak).toBe(2);
  service.mockClear();
  await act(async () => view.result.current.retryReport());
  expect(service).toHaveBeenCalledTimes(1);
});

it("keeps cached days separate from a cold failure", async () => {
  const service = vi.mocked(api.engagementStats);
  service.mockResolvedValue(result(readings(2)));
  const view = renderHook(report);
  await waitFor(() => expect(view.result.current.streak).toBe(2));
  view.unmount();
  service.mockRejectedValue(Error("offline"));
  const next = renderHook(report);
  await waitFor(() => {
    expect(next.result.current.failed).toBe(next.result.current.dayKey);
  });
  expect(next.result.current.streakDays).toHaveLength(90);
  expect(next.result.current.streak).toBe(2);
  expect(next.result.current.windowTotal).toBe(2400);
});
