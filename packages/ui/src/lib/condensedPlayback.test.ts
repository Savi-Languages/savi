import { afterEach, describe, expect, it, vi } from "vitest";
import type { ApiClient } from "./api";
import {
  getCondensedPlayback,
  loadCondensedPlayback,
  resetCondensedPlayback,
  setCondensedPlayback,
  skipTarget,
  SKIP_JOIN_GAP_MS,
} from "./condensedPlayback";

const writer = {
  putSetting: vi.fn().mockResolvedValue({}),
} as unknown as ApiClient;
afterEach(() => resetCondensedPlayback());

// Sidecar line windows (already padded by the daemon's PAD_MS).
const line = (startMs: number, endMs: number) => ({ startMs, endMs });

describe("skipTarget", () => {
  const lines = [line(2_000, 5_000), line(5_800, 8_000), line(20_000, 23_000)];

  it("never skips while inside a dialogue window", () => {
    expect(skipTarget(lines, 3_000)).toBeNull();
    expect(skipTarget(lines, 21_500)).toBeNull();
  });

  it("plays through short beats between lines", () => {
    // 5_000 → 5_800 is under the join threshold — cutting it would sound
    // machine-gunned, same rule the old capture-time condenser used.
    expect(skipTarget(lines, 5_400)).toBeNull();
  });

  it("jumps a long silence to the next dialogue window", () => {
    // 8_000 → 20_000 is a 12 s scene gap.
    expect(skipTarget(lines, 9_000)).toBe(20_000);
    expect(skipTarget(lines, 19_000)).toBe(20_000);
  });

  it("skips a long cold-open before the first line", () => {
    expect(skipTarget(lines, 0)).toBe(2_000);
  });

  it("does not skip after the last window", () => {
    expect(skipTarget(lines, 25_000)).toBeNull();
  });

  it("measures gaps between MERGED windows when padding overlaps", () => {
    // Two overlapping windows then a long gap: the overlap must not read as
    // "inside a gap".
    const overlapping = [
      line(1_000, 4_000),
      line(3_500, 6_000),
      line(10_000, 12_000),
    ];
    expect(skipTarget(overlapping, 3_800)).toBeNull();
    expect(skipTarget(overlapping, 7_000)).toBe(10_000);
  });

  it("ignores a target closer than the seek epsilon", () => {
    // Right at a window's edge the remaining distance is tiny; a seek would
    // just thrash the pipeline.
    const l = [line(2_000, 5_000), line(5_000 + SKIP_JOIN_GAP_MS + 1, 9_000)];
    expect(skipTarget(l, 5_000 + SKIP_JOIN_GAP_MS - 20)).toBeNull();
  });

  it("handles empty and unsorted input", () => {
    expect(skipTarget([], 1_000)).toBeNull();
    const unsorted = [line(20_000, 23_000), line(2_000, 5_000)];
    expect(skipTarget(unsorted, 9_000)).toBe(20_000);
  });
});

describe("loadCondensedPlayback", () => {
  it(
    "ignores an older account response " + "that resolves after the next load",
    async () => {
      let finish!: (value: { settings: Record<string, unknown> }) => void;
      const first = {
        getSettings: vi.fn(
          () =>
            new Promise((resolve) => {
              finish = resolve;
            }),
        ),
      } as unknown as ApiClient;
      const second = {
        getSettings: vi.fn().mockResolvedValue({
          settings: { condensedPlayback: { value: { enabled: false } } },
        }),
      } as unknown as ApiClient;
      const stale = loadCondensedPlayback(first);
      await loadCondensedPlayback(second);
      finish({ settings: { condensedPlayback: { value: { enabled: true } } } });
      await stale;
      expect(getCondensedPlayback().enabled).toBe(false);
    },
  );

  it("uses the safe default when the next account has no setting", async () => {
    setCondensedPlayback(writer, true);
    // prior write has completed before the new cloud read
    await Promise.resolve();
    const empty = {
      getSettings: vi.fn().mockResolvedValue({ settings: {} }),
    } as unknown as ApiClient;
    await loadCondensedPlayback(empty);
    expect(getCondensedPlayback().enabled).toBe(false);
  });

  it("a sign-out reset invalidates an in-flight account load", async () => {
    let finish!: (value: { settings: Record<string, unknown> }) => void;
    const pending = {
      getSettings: vi.fn(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      ),
    } as unknown as ApiClient;
    const load = loadCondensedPlayback(pending);
    resetCondensedPlayback();
    finish({ settings: { condensedPlayback: { value: { enabled: true } } } });
    await load;
    expect(getCondensedPlayback().enabled).toBe(false);
  });
});

it(
  "a successful explicit toggle fences " + "a read begun during the save",
  async () => {
    let save!: () => void;
    let read!: (value: unknown) => void;
    const api = {
      putSetting: () =>
        new Promise<void>((r) => {
          save = r;
        }),
      getSettings: () =>
        new Promise((r) => {
          read = r;
        }),
    } as unknown as ApiClient;
    setCondensedPlayback(api, true);
    const load = loadCondensedPlayback(api);
    save();
    await Promise.resolve();
    read({ settings: {} });
    expect(await load).toBe("stale");
    expect(getCondensedPlayback().enabled).toBe(true);
  },
);
