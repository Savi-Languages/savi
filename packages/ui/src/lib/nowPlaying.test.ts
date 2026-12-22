import { afterEach, describe, expect, it, vi } from "vitest";
import type { LibraryEpisode } from "./driveLibrary";
import {
  afterTakeChange,
  resetPlayerSession,
  clearNowPlaying,
  getNowPlaying,
  setNowPlaying,
  subscribeNowPlaying,
} from "./nowPlaying";

const ep = (id: string): LibraryEpisode => ({ id }) as unknown as LibraryEpisode;

afterEach(() => clearNowPlaying());

describe("nowPlaying store", () => {
  it("loads, replaces, and clears the playing episode", () => {
    expect(getNowPlaying()).toBeNull();
    setNowPlaying(ep("a"), "show-1");
    expect(getNowPlaying()?.episode.id).toBe("a");
    expect(getNowPlaying()?.showKey).toBe("show-1");
    setNowPlaying(ep("b"));
    expect(getNowPlaying()?.episode.id).toBe("b");
    clearNowPlaying();
    expect(getNowPlaying()).toBeNull();
  });

  it("re-opening the SAME episode does not emit — the mounted player must not churn mid-playback", () => {
    const first = ep("a");
    setNowPlaying(first, "show-1");
    const listener = vi.fn();
    const un = subscribeNowPlaying(listener);
    // Same id, same show context (e.g. expanding the mini bar re-runs the
    // route-derived effect): no state change, no emission, and crucially the
    // episode OBJECT identity is kept so React sees stable props.
    setNowPlaying(ep("a"), "show-1");
    expect(listener).not.toHaveBeenCalled();
    expect(getNowPlaying()?.episode).toBe(first);
    // A different show context for the same episode updates quietly-but-loudly:
    // one emission, episode identity still stable.
    setNowPlaying(ep("a"), "show-2");
    expect(listener).toHaveBeenCalledTimes(1);
    expect(getNowPlaying()?.episode).toBe(first);
    expect(getNowPlaying()?.showKey).toBe("show-2");
    un();
  });

  it("clearing when nothing plays does not emit", () => {
    const listener = vi.fn();
    const un = subscribeNowPlaying(listener);
    clearNowPlaying();
    expect(listener).not.toHaveBeenCalled();
    un();
  });
});

it("reloads only the rebuilt episode in its original session", () => {
  const episode = { ...ep("a"), source: "daemon" as const };
  setNowPlaying(episode);
  const refresh = afterTakeChange("a");
  afterTakeChange("b")();
  expect(getNowPlaying()?.revision).toBe(0);
  refresh();
  expect(getNowPlaying()?.revision).toBe(1);
  setNowPlaying(episode, "show");
  expect(getNowPlaying()?.revision).toBe(1);
  resetPlayerSession();
  setNowPlaying(episode);
  refresh();
  expect(getNowPlaying()?.revision).toBe(0);
});

it("switches between captures sharing a display path", () => {
  const a = { ...ep("show/a"), captureId: "first" };
  const b = { ...a, captureId: "second" };
  setNowPlaying(a);
  setNowPlaying(b);
  expect(getNowPlaying()?.episode).toBe(b);
});
