// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useEngagementClock } from "./useEngagementClock";

const enqueue = vi.hoisted(() => vi.fn());
vi.mock("./instances", () => ({
  queue: { enqueue: async (...args: unknown[]) => enqueue(...args) },
  drainSoon: vi.fn(),
}));

afterEach(() => {
  vi.restoreAllMocks();
  enqueue.mockClear();
});

it.each([2, 4, 5, 6])("excludes a %is Review visit", (seconds) => {
  let now = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  const view = renderHook(
    ({ review }) =>
      useEngagementClock({
        kind: "relisten",
        backgroundKind: "relisten",
        lang: "ja",
        enabled: !review,
        playing: () => !review,
        everPlayed: () => false,
      }),
    { initialProps: { review: false } },
  );
  const tick = () => view.result.current.sample();
  tick();
  for (let i = 0; i < 20; i++) {
    now += 1000;
    tick();
  }
  view.rerender({ review: true });
  tick();
  now += seconds * 1000;
  view.rerender({ review: false });
  tick();
  act(() => view.unmount());
  expect(enqueue).toHaveBeenCalledExactlyOnceWith(
    "session",
    expect.objectContaining({ engagedMs: 20_000 }),
  );
});
