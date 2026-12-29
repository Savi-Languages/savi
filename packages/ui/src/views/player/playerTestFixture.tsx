import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, vi } from "vitest";
import type { AnnotatedResponse } from "../../lib/types";
import type { LibraryEpisode } from "../../lib/driveLibrary";
import type {
  PositionStore,
  RemotePositions,
  StoredPosition,
} from "../../lib/playbackPosition";

const playerMocks = vi.hoisted(() => {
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
    /** Cloud reads fail (offline, a 5xx) while writes still go through. */
    getFails: false,
    annotations: null as AnnotatedResponse | null,
    firstLine: "hola",
    secondLine: "line 1",
    remote: null as unknown,
    /** engagement.sample() calls, as media positions (s) at the time. */
    clockSamples: [] as number[],
    audio: null as HTMLAudioElement | null,
    /** Events the player queued for the cloud (heard lines etc.). */
    enqueued: [] as { kind: string; payload: unknown }[],
    /** Where the first dialogue line starts (ms) — a long intro for the
     *  condensed-skip tests. */
    introMs: 1_000,
    lineCount: 120,
    /** The streaming player stand-in: off by default, so the other tests run
     *  the <audio src> path exactly as before. */
    stream: {
      supported: false,
      legacyDuration: false,
      declaredDurationMs: null as number | null,
      startGate: null as Promise<void> | null,
      extendDuration: null as ((ms: number) => void) | null,
      startResult: true as boolean | "throw",
      instances: [] as Array<{
        opts: { knownDurationMs: number; onFatal: (e: unknown) => void };
      }>,
      restarts: 0,
      destroyed: 0,
    },
  };
  const showPoster = vi.fn(async (_key: string, title: string) => ({
    posterUrl: "/" + title + ".jpg",
    backdropUrl: null,
  }));
  return { state, showPoster };
});

vi.mock("../../lib/instances", async () => {
  const { PlaybackPositions } = await import("../../lib/playbackPosition");
  const remote: RemotePositions = {
    async get(key: string) {
      if (playerMocks.state.gate) await playerMocks.state.gate;
      if (playerMocks.state.getFails) throw new Error("GET failed");
      return (
        (playerMocks.state.cloud.get(key) as StoredPosition | undefined) ?? null
      );
    },
    async put(key: string, row: StoredPosition, opts: { keepalive: boolean }) {
      playerMocks.state.puts.push({
        key,
        positionMs: row.positionMs,
        keepalive: opts.keepalive,
      });
      // Last-write-wins, ties accept — the server's rule.
      const cur = playerMocks.state.cloud.get(key) as
        StoredPosition | undefined;
      if (cur && row.updatedAtMs < cur.updatedAtMs) return cur;
      playerMocks.state.cloud.set(key, row);
      return row;
    },
  };
  playerMocks.state.remote = remote;
  return {
    positions: new PlaybackPositions(
      playerMocks.state.storage as unknown as PositionStore,
      {
        remote,
        hash: async (k: string) => `h(${k})`,
        // Read the clock at CALL time, so the store and the test's fake clock
        // (vi.setSystemTime) agree — a captured real Date.now made every cloud
        // row look newer, and would start failing these tests in 2027.
        now: () => Date.now(),
      },
    ),
    api: {
      baseUrl: "",
      token: "dev:test",
      showPoster: playerMocks.showPoster,
      translate: vi.fn(),
    },
    daemonApi: {
      baseUrl: "",
      token: "",
      async getAnnotated() {
        if (!playerMocks.state.annotations) throw new Error("no daemon");
        return playerMocks.state.annotations;
      },
      audioUrl: () => "/synthetic-preview.m4a",
      getSynthesis: () => Promise.resolve(null),
    },
    drainSoon: () => {},
    queue: {
      enqueue: (kind: string, payload: unknown) => {
        playerMocks.state.enqueued.push({ kind, payload });
        return Promise.resolve();
      },
    },
  };
});

vi.mock("../../lib/audioSource", () => ({
  resolveAudioUrl: () => Promise.resolve({ url: "blob:episode" }),
  resolveSidecar: (selected: LibraryEpisode) =>
    Promise.resolve({
      title: "Ep",
      source: "test",
      lang: selected.lang ?? "es",
      spans: [],
      // A line every 10 s across the whole 20-minute episode, so any span the
      // tracker wrongly treats as listening fires lines.
      lines: Array.from({ length: playerMocks.state.lineCount }, (_, i) => ({
        index: i,
        text:
          i === 0
            ? playerMocks.state.firstLine
            : i === 1
              ? playerMocks.state.secondLine
              : `line ${i}`,
        startMs: i * 10_000 + playerMocks.state.introMs,
        endMs: i * 10_000 + playerMocks.state.introMs + 4_000,
        sourceStartMs: i * 10_000 + playerMocks.state.introMs,
      })),
    }),
  primeServiceWorkerToken: () => Promise.resolve(true),
  episodeRangeFetcher: () => async () => ({
    bytes: new Uint8Array(),
    totalSize: 0,
  }),
}));

vi.mock("../../lib/streamingAudio", () => ({
  StreamingAudio: class {
    static supported() {
      return playerMocks.state.stream.supported;
    }
    opts: { knownDurationMs: number; onFatal: (e: unknown) => void };
    constructor(
      _audio: HTMLAudioElement,
      _fetch: unknown,
      opts: { knownDurationMs: number; onFatal: (e: unknown) => void },
    ) {
      this.opts = opts;
      playerMocks.state.stream.instances.push(this);
    }
    async start() {
      if (playerMocks.state.stream.startGate)
        await playerMocks.state.stream.startGate;
      if (playerMocks.state.stream.startResult === "throw")
        throw new Error("head fetch failed");
      return playerMocks.state.stream.startResult;
    }
    get declaredDurationMs() {
      return playerMocks.state.stream.declaredDurationMs;
    }
    usesDurationHint() {
      return playerMocks.state.stream.legacyDuration;
    }
    async extendDurationHint(ms: number) {
      playerMocks.state.stream.extendDuration?.(ms);
    }
    restart() {
      playerMocks.state.stream.restarts++;
    }
    destroy() {
      playerMocks.state.stream.destroyed++;
    }
  },
}));

vi.mock("../../lib/useEngagementClock", () => ({
  useEngagementClock: () => ({
    sample: () =>
      playerMocks.state.clockSamples.push(
        playerMocks.state.audio?.currentTime ?? -1,
      ),
  }),
}));
vi.mock("../TargetWordsPanel", () => ({ default: () => null }));

import PlayerView from "../PlayerView";
import type { PlaybackHandoff } from "../../lib/playbackHandoff";
import { positions } from "../../lib/instances";
import { setCondensedPlayback } from "../../lib/condensedPlayback";
import { resetPosterCache } from "../../lib/usePoster";
import type { ApiClient } from "../../lib/api";

const settingsApi = {
  putSetting: () => Promise.resolve(),
} as unknown as ApiClient;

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
  const m = {
    readyState: 0,
    currentTime: 0,
    paused: true,
    ended: false,
    error: null as MediaError | null,
    /** What the element reports once it has metadata. An unindexed fragmented
     *  file reveals its length as fragments arrive (`grow`). */
    duration: DUR_S,
    /** End of the buffered range, for "the whole file has been read". */
    bufferedEnd: 0,
  };
  Object.defineProperties(el, {
    readyState: { get: () => m.readyState, configurable: true },
    // Like a real element: a seek fires `timeupdate` (asynchronously), and is
    // clamped to the duration the element knows.
    currentTime: {
      get: () => m.currentTime,
      set: (v: number) => {
        m.currentTime = m.readyState >= 1 ? Math.min(v, m.duration) : v;
        queueMicrotask(() => el.dispatchEvent(new Event("timeupdate")));
      },
      configurable: true,
    },
    duration: {
      get: () => (m.readyState >= 1 ? m.duration : NaN),
      configurable: true,
    },
    buffered: {
      get: () => ({
        length: m.bufferedEnd > 0 ? 1 : 0,
        start: () => 0,
        end: () => m.bufferedEnd,
      }),
      configurable: true,
    },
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
    m.paused = true; // load() sets paused, without a pause event
    // Queued, like a real element — so a play() right after load() runs
    // before it, and it sees paused === false.
    queueMicrotask(() => el.dispatchEvent(new Event("timeupdate")));
  });
  return {
    m,
    metadata() {
      m.readyState = 1;
      el.dispatchEvent(new Event("loadedmetadata"));
    },
    /** What Chrome does when a MediaSource gets its init segment: readiness
     *  first, then `durationchange`, THEN `loadedmetadata`. */
    streamMetadata() {
      m.readyState = 1;
      el.dispatchEvent(new Event("durationchange"));
      el.dispatchEvent(new Event("loadedmetadata"));
    },
    at(seconds: number) {
      m.currentTime = seconds;
      vi.setSystemTime(Date.now() + 200); // past the 100 ms sample throttle
      el.dispatchEvent(new Event("timeupdate"));
    },
    /** The element learns more of an unindexed file's length. */
    grow(seconds: number) {
      m.duration = seconds;
      el.dispatchEvent(new Event("durationchange"));
    },
    /** The whole file has been read: its length is final. */
    fullyBuffered() {
      m.bufferedEnd = m.duration;
      el.dispatchEvent(new Event("progress"));
    },
    fail(code = 4) {
      m.error = { code, message: "Format error" } as MediaError;
      el.dispatchEvent(new Event("error"));
    },
    /** Playback reaches the end. Per the spec, `ended` is already true when
     *  the element fires `pause`, and `ended` follows. */
    end() {
      m.currentTime = DUR_S;
      m.paused = true;
      m.ended = true;
      el.dispatchEvent(new Event("pause"));
      el.dispatchEvent(new Event("ended"));
    },
  };
}

const flush = () =>
  act(async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
  });

function setVisibility(v: "visible" | "hidden") {
  Object.defineProperty(document, "visibilityState", {
    value: v,
    configurable: true,
  });
  document.dispatchEvent(new Event("visibilitychange"));
}

async function mount({
  selected = episode,
  ...extra
}: {
  autoPlay?: boolean;
  queueLoading?: boolean;
  handoff?: PlaybackHandoff;
  selected?: LibraryEpisode;
} = {}) {
  const view = render(
    <PlayerView
      {...extra}
      episode={selected}
      onBack={() => {}}
      onSynthesis={() => {}}
    />,
  );
  const media = fakeMedia(view.container.querySelector("audio")!);
  playerMocks.state.audio = view.container.querySelector("audio");
  await flush();
  return { ...view, media };
}

const heard = () =>
  playerMocks.state.enqueued.filter((e) => e.kind === "heardText").length;
const local = () =>
  JSON.parse(
    playerMocks.state.storage.getItem("savi.pos:cap-1") ?? "null",
  ) as StoredPosition | null;
const play = () =>
  fireEvent.click(screen.getByRole("button", { name: "Play" }));

function armSleepTimer() {
  fireEvent.click(screen.getByRole("button", { name: "Sleep timer" }));
  fireEvent.click(screen.getByRole("button", { name: "5 min" }));
}

export function installPlayerFixture() {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(1_800_000_000_000);
    vi.stubGlobal("requestAnimationFrame", () => 0);
    vi.stubGlobal("cancelAnimationFrame", () => {});
    // jsdom has no layout; the transcript auto-scroll calls this.
    Element.prototype.scrollIntoView = () => {};
    playerMocks.state.storage.map.clear();
    // One store instance per Vitest suite: reset its throttle + hold state.
    positions.setRemote(playerMocks.state.remote as RemotePositions);
    playerMocks.state.cloud.clear();
    playerMocks.state.puts.length = 0;
    playerMocks.state.gate = null;
    playerMocks.state.getFails = false;
    positions.setUser(null);
    playerMocks.state.audio = null;
    playerMocks.state.clockSamples.length = 0;
    playerMocks.state.enqueued.length = 0;
    playerMocks.state.introMs = 1_000;
    playerMocks.state.lineCount = 120;
    playerMocks.state.annotations = null;
    playerMocks.state.firstLine = "hola";
    playerMocks.state.secondLine = "line 1";
    playerMocks.state.stream.supported = false;
    playerMocks.state.stream.legacyDuration = false;
    playerMocks.state.stream.declaredDurationMs = null;
    playerMocks.state.stream.startGate = null;
    playerMocks.state.stream.extendDuration = null;
    playerMocks.state.stream.startResult = true;
    playerMocks.state.stream.instances.length = 0;
    playerMocks.state.stream.restarts = 0;
    playerMocks.state.stream.destroyed = 0;
    setCondensedPlayback(settingsApi, false);
    setVisibility("visible");
  });

  afterEach(() => {
    cleanup();
    Reflect.deleteProperty(navigator, "mediaSession");
    resetPosterCache();
    playerMocks.showPoster.mockClear();
    vi.restoreAllMocks();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
}

export {
  playerMocks,
  settingsApi,
  episode,
  KEY,
  fakeMedia,
  flush,
  setVisibility,
  mount,
  heard,
  local,
  play,
  armSleepTimer,
};
