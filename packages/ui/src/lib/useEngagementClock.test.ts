// @vitest-environment jsdom
import { renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useEngagementClock } from "./useEngagementClock";

const enqueue = vi.hoisted(() => vi.fn());
vi.mock("./instances", () => ({ queue: { enqueue } }));

afterEach(() => {
  vi.restoreAllMocks();
  enqueue.mockClear();
});

it.each([2, 4, 5, 6])("excludes a %is Review visit", (seconds) => {
  let now = 0;
  let review = false;
  let playing = true;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  const view = renderHook(() => useEngagementClock({
    kind: "relisten",
    backgroundKind: "relisten",
    lang: "ja",
    enabled: () => !review,
    playing: () => playing,
    everPlayed: () => false,
  }));
  const tick = () => view.result.current.sample();
  tick();
  for (let i = 0; i < 20; i++) {
    now += 1000;
    tick();
  }
  review = true;
  playing = false;
  tick();
  now += seconds * 1000;
  review = false;
  tick();
  view.unmount();
  expect(enqueue).toHaveBeenCalledExactlyOnceWith(
    "session", expect.objectContaining({ engagedMs: 20000 }),
  );
});
