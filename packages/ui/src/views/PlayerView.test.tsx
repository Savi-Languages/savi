// @vitest-environment jsdom
//
// The resume-point rules in PlayerView, driven through the real component with
// a scripted <audio> element (jsdom has no media pipeline) and a real
// PlaybackPositions over in-memory storage + a fake cloud. Each test is one of
// the ways a GOOD resume point used to get overwritten with a fresh clock
// (PR #84 review): saving before metadata, re-saving a paused position on
// every hide, saving the 0 a recovery `load()` produces, losing the unmount
// flush, and a late cloud answer yanking the playhead after Play.

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LibraryEpisode } from "../lib/driveLibrary";
import type { PositionStore, RemotePositions, StoredPosition } from "../lib/playbackPosition";

const h = vi.hoisted(() => {
  class MemoryStorage {
    map = new Map<string, string>();
    getItem(k: string) {
      return this.map.get(k) ?? null;
    }
    setItem(k: string, v: string) {
      this.map.set(k, v);
    }
    removeItem(k: string) {
      this.map.delete(k);
    }
  }
  const state = {
    storage: new MemoryStorage(),
    cloud: new Map<string, unknown>(),
    puts: [] as { key: string; positionMs: number; keepalive: boolean }[],
    /** When set, cloud reads wait on this until the test releases them. */
    gate: null as Promise<void> | null,
    remote: null as unknown,
    /** engagement.sample() calls, as media positions (s) at the time. */
    clockSamples: [] as number[],
    audio: null as HTMLAudioElement | null,
  };
  return { state, MemoryStorage };
});

vi.mock("../lib/instances", async () => {
  const { PlaybackPositions } = await import("../lib/playbackPosition");
  const remote: RemotePositions = {
    async get(key: string) {
      if (h.state.gate) await h.state.gate;
      return (h.state.cloud.get(key) as StoredPosition | undefined) ?? null;
    },
    async put(key: string, row: StoredPosition, opts: { keepalive: boolean }) {
      h.state.puts.push({ key, positionMs: row.positionMs, keepalive: opts.keepalive });
      h.state.cloud.set(key, row);
      return row;
    },
  };
  h.state.remote = remote;
  return {
    positions: new PlaybackPositions(h.state.storage as unknown as PositionStore, {
      remote,
      hash: async (k: string) => `h(${k})`,
    }),
    daemonApi: { getAnnotated: () => Promise.reject(new Error("no daemon")) },
    drainSoon: () => {},
    queue: { enqueue: () => Promise.resolve() },
  };
});

vi.mock("../lib/audioSource", () => ({
  resolveAudioUrl: () => Promise.resolve({ url: "blob:episode" }),
  resolveSidecar: () =>
    Promise.resolve({
      title: "Ep",
      source: "test",
      lang: "es",
      spans: [],
      lines: [{ index: 0, text: "hola", startMs: 1000, endMs: 3000, sourceStartMs: 1000 }],
    }),
  primeServiceWorkerToken: () => Promise.resolve(),
}));

vi.mock("../lib/useEngagementClock", () => ({
  useEngagementClock: () => ({ sample: () => h.state.clockSamples.push(h.state.audio?.currentTime ?? -1) }),
}));
vi.mock("./TargetWordsPanel", () => ({ default: () => null }));

import PlayerView from "./PlayerView";
import { positions } from "../lib/instances";

const episode = {
  id: "Show/Ep 1",
  captureId: "cap-1",
  title: "Ep 1",
  lang: "es",
  lineCount: 1,
  durationMs: 1_200_000,
  takeCount: 1,
  source: "drive",
} as unknown as LibraryEpisode;
const KEY = "h(cap-1)";
const DUR_S = 1200;

/** Script the <audio> element jsdom renders but can't play. */
function fakeMedia(el: HTMLAudioElement) {
  const m = { readyState: 0, currentTime: 0, paused: true, ended: false, error: null as MediaError | null };
  Object.defineProperties(el, {
    readyState: { get: () => m.readyState, configurable: true },
    currentTime: { get: () => m.currentTime, set: (v: number) => (m.currentTime = v), configurable: true },
    duration: { get: () => (m.readyState >= 1 ? DUR_S : NaN), configurable: true },
    paused: { get: () => m.paused, configurable: true },
    ended: { get: () => m.ended, configurable: true },
    error: { get: () => m.error, configurable: true },
    played: { get: () => ({ length: m.paused ? 0 : 1 }), configurable: true },
  });
  el.play = vi.fn(async () => {
    m.paused = false;
    el.dispatchEvent(new Event("play"));
  });
  el.pause = vi.fn(() => {
    m.paused = true;
    el.dispatchEvent(new Event("pause"));
  });
  // What Chromium does: load() snaps the position to 0, drops readiness, and
  // fires timeupdate — with no pause event for an errored element.
  el.load = vi.fn(() => {
    m.error = null;
    m.readyState = 0;
    m.currentTime = 0;
    el.dispatchEvent(new Event("timeupdate"));
  });
  return {
    m,
    metadata() {
      m.readyState = 1;
      el.dispatchEvent(new Event("loadedmetadata"));
    },
    at(seconds: number) {
      m.currentTime = seconds;
      vi.setSystemTime(Date.now() + 200); // past the 100 ms sample throttle
      el.dispatchEvent(new Event("timeupdate"));
    },
    fail() {
      m.error = { code: 4, message: "Format error" } as MediaError;
      el.dispatchEvent(new Event("error"));
    },
  };
}

const flush = () => act(async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
});

function setVisibility(v: "visible" | "hidden") {
  Object.defineProperty(document, "visibilityState", { value: v, configurable: true });
  document.dispatchEvent(new Event("visibilitychange"));
}

async function mount() {
  const view = render(<PlayerView episode={episode} onBack={() => {}} onSynthesis={() => {}} />);
  const media = fakeMedia(view.container.querySelector("audio")!);
  h.state.audio = view.container.querySelector("audio");
  await flush();
  return { ...view, media };
}

const local = () => JSON.parse(h.state.storage.getItem("savi.pos:cap-1") ?? "null") as StoredPosition | null;
const play = () => fireEvent.click(screen.getByRole("button", { name: "Play" }));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(1_800_000_000_000);
  vi.stubGlobal("requestAnimationFrame", () => 0);
  vi.stubGlobal("cancelAnimationFrame", () => {});
  h.state.storage.map.clear();
  // One store instance for the whole file: reset its throttle + hold state.
  positions.setRemote(h.state.remote as RemotePositions);
  h.state.cloud.clear();
  h.state.puts.length = 0;
  h.state.gate = null;
  h.state.clockSamples.length = 0;
  setVisibility("visible");
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("PlayerView resume points", () => {
  it("Play before metadata saves nothing — then resumes at the other device's spot", async () => {
    // Another device left this episode at 10:00.
    h.state.cloud.set(KEY, { positionMs: 600_000, durationMs: null, updatedAtMs: 1_799_999_000_000 });
    const { media } = await mount();
    play();
    media.at(0); // metadata not in: the element's 0 is not the listener's
    await flush();
    expect(h.state.puts).toEqual([]);
    expect(local()).toBeNull();
    media.metadata();
    expect(media.m.currentTime).toBe(600);
  });

  it("a hide after a pause does not re-save the paused position with a fresh clock", async () => {
    const { media } = await mount();
    media.metadata();
    play();
    media.at(100);
    fireEvent.click(screen.getByRole("button", { name: "Pause" }));
    await flush();
    const puts = h.state.puts.length;
    expect(h.state.puts.at(-1)?.positionMs).toBe(100_000);
    // Paused, the listener carries on on the phone; this tab is hidden later.
    vi.setSystemTime(Date.now() + 60_000);
    setVisibility("hidden");
    window.dispatchEvent(new Event("pagehide"));
    document.dispatchEvent(new Event("freeze"));
    await flush();
    expect(h.state.puts.length).toBe(puts);
  });

  it("coming back to a paused player follows a newer position from the other device", async () => {
    const { media } = await mount();
    media.metadata();
    play();
    media.at(900);
    fireEvent.click(screen.getByRole("button", { name: "Pause" }));
    await flush();
    // The phone moved on to 16:40 after this pause.
    h.state.cloud.set(KEY, { positionMs: 1_000_000, durationMs: null, updatedAtMs: Date.now() + 5_000 });
    setVisibility("hidden");
    setVisibility("visible");
    await flush();
    expect(media.m.currentTime).toBe(1_000);
  });

  it("a recovery reload's 0 is never saved, and leaving still saves the real spot", async () => {
    const { media, unmount } = await mount();
    media.metadata();
    play();
    media.at(300);
    media.fail(); // auto-recovery: load() → currentTime 0 → timeupdate
    await flush();
    expect(media.m.currentTime).toBe(0);
    media.at(0);
    await flush();
    expect(local()?.positionMs).toBe(300_000);
    expect(h.state.puts.every((p) => p.positionMs !== 0)).toBe(true);
    unmount();
    await flush();
    expect(h.state.puts.at(-1)?.positionMs).toBe(300_000);
  });

  it("leaving the player flushes the last position to the cloud (the ref is gone by then)", async () => {
    const { media, unmount } = await mount();
    media.metadata();
    play();
    media.at(50); // first save: local + cloud
    media.at(52); // inside the 5 s throttle: not saved yet
    await flush();
    expect(h.state.puts.map((p) => p.positionMs)).toEqual([50_000]);
    unmount();
    await flush();
    expect(h.state.puts.at(-1)?.positionMs).toBe(52_000);
  });

  it("a late cloud answer never moves the playhead after the listener pressed Play", async () => {
    h.state.storage.setItem("savi.pos:cap-1", JSON.stringify({ positionMs: 100_000, durationMs: null, updatedAtMs: 1 }));
    let release!: () => void;
    h.state.gate = new Promise((r) => (release = r));
    h.state.cloud.set(KEY, { positionMs: 1_000_000, durationMs: null, updatedAtMs: 2 });
    const { media } = await mount();
    media.metadata();
    expect(media.m.currentTime).toBe(100); // local copy, at once
    play();
    media.at(101);
    release();
    await flush();
    expect(media.m.currentTime).toBe(101);
  });

  it("a late cloud answer before any interaction moves the playhead once", async () => {
    h.state.storage.setItem("savi.pos:cap-1", JSON.stringify({ positionMs: 100_000, durationMs: null, updatedAtMs: 1 }));
    let release!: () => void;
    h.state.gate = new Promise((r) => (release = r));
    h.state.cloud.set(KEY, { positionMs: 1_000_000, durationMs: null, updatedAtMs: 2 });
    const { media } = await mount();
    media.metadata();
    // Our write is held until the read settles — nothing raced it.
    expect(h.state.puts).toEqual([]);
    release();
    await flush();
    expect(media.m.currentTime).toBe(1000);
    // A later metadata (a recovery reload) does not apply it again.
    media.m.currentTime = 990;
    media.metadata();
    expect(media.m.currentTime).toBe(990);
  });

  it("Play anchors the engagement clock where playback (re)starts", async () => {
    // A lock-screen resume never runs the rAF loop; without this sample the
    // next screen-off tick finds no anchor and credits nothing for the gap.
    const { media } = await mount();
    media.metadata();
    media.m.currentTime = 42;
    h.state.clockSamples.length = 0;
    play();
    expect(h.state.clockSamples).toContain(42);
  });

  it("a seek samples the clock right before AND right after the jump", async () => {
    const { media } = await mount();
    media.metadata();
    media.m.currentTime = 10;
    h.state.clockSamples.length = 0;
    fireEvent.click(screen.getByRole("button", { name: "Next line" })); // no line after 10 s → no-op
    fireEvent.change(screen.getByLabelText("Seek"), { target: { value: "600000" } });
    expect(h.state.clockSamples).toEqual([10, 600]);
  });

  it("Retry re-resolves the audio URL when it never loaded", async () => {
    const src = await import("../lib/audioSource");
    const resolve = vi.spyOn(src, "resolveAudioUrl").mockRejectedValueOnce(new Error("mint failed"));
    render(<PlayerView episode={episode} onBack={() => {}} onSynthesis={() => {}} />);
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await flush();
    expect(resolve).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  });
});
