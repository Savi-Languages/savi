// @vitest-environment jsdom
//
// The resume-point rules in PlayerView, driven through the real component with
// a scripted <audio> element (jsdom has no media pipeline) and a real
// PlaybackPositions over in-memory storage + a fake cloud. Each test is one of
// the ways a GOOD resume point used to get overwritten with a fresh clock
// (PR #84 review): saving before metadata, re-saving a paused position on
// every hide, saving the 0 a recovery `load()` produces, losing the unmount
// flush, and a late cloud answer yanking the playhead after Play.

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AnnotatedResponse } from "../lib/types";
import type { LibraryEpisode } from "../lib/driveLibrary";
import type {
  PositionStore,
  RemotePositions,
  StoredPosition,
} from "../lib/playbackPosition";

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
  return { state, MemoryStorage, showPoster };
});

vi.mock("../lib/instances", async () => {
  const { PlaybackPositions } = await import("../lib/playbackPosition");
  const remote: RemotePositions = {
    async get(key: string) {
      if (h.state.gate) await h.state.gate;
      if (h.state.getFails) throw new Error("GET failed");
      return (h.state.cloud.get(key) as StoredPosition | undefined) ?? null;
    },
    async put(key: string, row: StoredPosition, opts: { keepalive: boolean }) {
      h.state.puts.push({
        key,
        positionMs: row.positionMs,
        keepalive: opts.keepalive,
      });
      // Last-write-wins, ties accept — the server's rule.
      const cur = h.state.cloud.get(key) as StoredPosition | undefined;
      if (cur && row.updatedAtMs < cur.updatedAtMs) return cur;
      h.state.cloud.set(key, row);
      return row;
    },
  };
  h.state.remote = remote;
  return {
    positions: new PlaybackPositions(
      h.state.storage as unknown as PositionStore,
      {
        remote,
        hash: async (k: string) => `h(${k})`,
        // Read the clock at CALL time, so the store and the test's fake clock
        // (vi.setSystemTime) agree — a captured real Date.now made every cloud
        // row look newer, and would start failing these tests in 2027.
        now: () => Date.now(),
      },
    ),
    api: { baseUrl: "", token: "dev:test", showPoster: h.showPoster },
    daemonApi: {
      baseUrl: "",
      token: "",
      async getAnnotated() {
        if (!h.state.annotations) throw new Error("no daemon");
        return h.state.annotations;
      },
      audioUrl: () => "/synthetic-preview.m4a",
      getSynthesis: () => Promise.resolve(null),
    },
    drainSoon: () => {},
    queue: {
      enqueue: (kind: string, payload: unknown) => {
        h.state.enqueued.push({ kind, payload });
        return Promise.resolve();
      },
    },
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
      // A line every 10 s across the whole 20-minute episode, so any span the
      // tracker wrongly treats as listening fires lines.
      lines: Array.from({ length: h.state.lineCount }, (_, i) => ({
        index: i,
        text:
          i === 0
            ? h.state.firstLine
            : i === 1
              ? h.state.secondLine
              : `line ${i}`,
        startMs: i * 10_000 + h.state.introMs,
        endMs: i * 10_000 + h.state.introMs + 4_000,
        sourceStartMs: i * 10_000 + h.state.introMs,
      })),
    }),
  primeServiceWorkerToken: () => Promise.resolve(true),
  episodeRangeFetcher: () => async () => ({
    bytes: new Uint8Array(),
    totalSize: 0,
  }),
}));

vi.mock("../lib/streamingAudio", () => ({
  StreamingAudio: class {
    static supported() {
      return h.state.stream.supported;
    }
    opts: { knownDurationMs: number; onFatal: (e: unknown) => void };
    constructor(
      _audio: HTMLAudioElement,
      _fetch: unknown,
      opts: { knownDurationMs: number; onFatal: (e: unknown) => void },
    ) {
      this.opts = opts;
      h.state.stream.instances.push(this);
    }
    async start() {
      if (h.state.stream.startGate) await h.state.stream.startGate;
      if (h.state.stream.startResult === "throw")
        throw new Error("head fetch failed");
      return h.state.stream.startResult;
    }
    get declaredDurationMs() {
      return h.state.stream.declaredDurationMs;
    }
    usesDurationHint() {
      return h.state.stream.legacyDuration;
    }
    async extendDurationHint(ms: number) {
      h.state.stream.extendDuration?.(ms);
    }
    restart() {
      h.state.stream.restarts++;
    }
    destroy() {
      h.state.stream.destroyed++;
    }
  },
}));

vi.mock("../lib/useEngagementClock", () => ({
  useEngagementClock: () => ({
    sample: () => h.state.clockSamples.push(h.state.audio?.currentTime ?? -1),
  }),
}));
vi.mock("./TargetWordsPanel", () => ({ default: () => null }));

import PlayerView from "./PlayerView";
import { PlaybackHandoff } from "../lib/playbackHandoff";
import { positions } from "../lib/instances";
import { setCondensedPlayback } from "../lib/condensedPlayback";
import { resetPosterCache } from "../lib/usePoster";
import type { ApiClient } from "../lib/api";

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
  h.state.audio = view.container.querySelector("audio");
  await flush();
  return { ...view, media };
}

it("uses the Coast reader for queued reading and listening", async () => {
  h.state.lineCount = 3;
  const { container, media } = await mount();
  act(() => media.metadata());
  const audio = container.querySelector("audio");
  const reader = container.querySelector(".reading-reader");
  expect(reader).toBeTruthy();
  expect(reader?.querySelector(".reading-paper .reading-cue")).toBeTruthy();
  const seek = screen.getByRole("slider", { name: "Seek" });
  expect(seek.closest(".reader-transport")).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "Listen" }));
  expect(reader?.getAttribute("data-mode")).toBe("listen");
  expect(reader?.querySelector(".record-play")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Read" }));
  expect(reader?.getAttribute("data-mode")).toBe("read");
  expect(container.querySelector("audio")).toBe(audio);
});

it("continues once when the queue arrives after the episode ends", async () => {
  const { media, rerender } = await mount({ queueLoading: true });
  const onEnded = vi.fn();
  act(() => {
    media.metadata();
    media.end();
  });
  const props = {
    episode,
    onBack: () => {},
    onSynthesis: () => {},
    nextEpisode: { ...episode, id: "next", captureId: "second" },
    onEnded,
  };
  rerender(<PlayerView {...props} />);
  rerender(<PlayerView {...props} minimized />);
  expect(onEnded).toHaveBeenCalledOnce();
});

const heard = () =>
  h.state.enqueued.filter((e) => e.kind === "heardText").length;
const local = () =>
  JSON.parse(
    h.state.storage.getItem("savi.pos:cap-1") ?? "null",
  ) as StoredPosition | null;
const play = () =>
  fireEvent.click(screen.getByRole("button", { name: "Play" }));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(1_800_000_000_000);
  vi.stubGlobal("requestAnimationFrame", () => 0);
  vi.stubGlobal("cancelAnimationFrame", () => {});
  // jsdom has no layout; the transcript auto-scroll calls this.
  Element.prototype.scrollIntoView = () => {};
  h.state.storage.map.clear();
  // One store instance for the whole file: reset its throttle + hold state.
  positions.setRemote(h.state.remote as RemotePositions);
  h.state.cloud.clear();
  h.state.puts.length = 0;
  h.state.gate = null;
  h.state.getFails = false;
  positions.setUser(null);
  h.state.clockSamples.length = 0;
  h.state.enqueued.length = 0;
  h.state.introMs = 1_000;
  h.state.lineCount = 120;
  h.state.annotations = null;
  h.state.firstLine = "hola";
  h.state.secondLine = "line 1";
  h.state.stream.supported = false;
  h.state.stream.legacyDuration = false;
  h.state.stream.declaredDurationMs = null;
  h.state.stream.startGate = null;
  h.state.stream.extendDuration = null;
  h.state.stream.startResult = true;
  h.state.stream.instances.length = 0;
  h.state.stream.restarts = 0;
  h.state.stream.destroyed = 0;
  setCondensedPlayback(settingsApi, false);
  setVisibility("visible");
});

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(navigator, "mediaSession");
  resetPosterCache();
  h.showPoster.mockClear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("PlayerView transcript tools", () => {
  beforeEach(() => {
    h.state.lineCount = 3;
  });

  it(
    "attributes heard lines to the " +
      "transcript language on older " +
      "recordings",
    async () => {
      const { media } = await mount({ selected: { ...episode, lang: null } });
      media.metadata();
      play();
      for (const second of [1, 2, 3, 4, 5, 6]) media.at(second);
      await flush();
      expect(h.state.enqueued).toContainEqual({
        kind: "heardText",
        payload: expect.objectContaining({ lang: "es", text: "hola" }),
      });
    },
  );

  it("excludes sound labels from synced listening history", async () => {
    h.state.firstLine = "（エンジン音）";
    const { media } = await mount({ selected: { ...episode, lang: "ja" } });
    media.metadata();
    play();
    for (let second = 1; second <= 16; second++) media.at(second);
    await flush();
    const lines = h.state.enqueued
      .filter((e) => e.kind === "heardText")
      .map((e) => (e.payload as { text: string }).text);
    expect(lines).toEqual(["line 1"]);
  });

  it("defines Japanese words without episode analysis", async () => {
    const { offlineReadingDictionary } =
      await import("../lib/offlineReadingDictionary");
    const watch = await import("../lib/watchReview");
    const send = vi
      .spyOn(watch, "watchReviewRequest")
      .mockImplementation(async (_path, method, body) => {
        if (method === "GET") return { items: [] };
        if (method === "POST") return { ...(body as object), id: "first" };
        return { id: "first", state: "scheduled" };
      });
    const lookup = vi.spyOn(offlineReadingDictionary, "lookup");
    lookup.mockResolvedValue({
      lang: "ja",
      term: "少佐",
      entries: [
        {
          kanji: ["少佐"],
          readings: ["しょうさ"],
          senses: [{ pos: ["noun"], glosses: ["major"] }],
        },
      ],
    });
    try {
      vi.spyOn(offlineReadingDictionary, "longest").mockResolvedValue(null);
      h.state.firstLine = "少佐の許可。";
      const { container } = await mount({
        selected: { ...episode, source: "daemon", lang: "ja" },
      });
      const word = screen.getByRole("button", { name: "少佐" });
      expect(word.classList.contains("w-new")).toBe(false);
      expect(container.querySelector(".line-text")?.textContent).toContain(
        h.state.firstLine,
      );
      fireEvent.click(word);
      await waitFor(
        () => {
          const sheet = screen.getByRole("dialog", { name: "少佐" });
          expect(sheet.textContent).toContain("major");
        },
        { timeout: 8000 },
      );
      expect(lookup).toHaveBeenCalledWith("ja", "少佐");
      const dialog = screen.getByRole("dialog", { name: "少佐" });
      expect(dialog.textContent).not.toContain("Export to Anki");
      expect(dialog.textContent).toContain("Choose a word or phrase");
      expect(dialog.textContent).toContain("Ask a follow-up");
      expect(dialog.textContent).toContain("Show examples and AI explanation");
      expect(dialog.textContent).toContain("Learn this word");
      fireEvent.click(screen.getByRole("button", { name: "Save word" }));
      expect(
        (await screen.findByRole("button", { name: "Saved" })).hasAttribute(
          "disabled",
        ),
      ).toBe(true);
      fireEvent.click(screen.getByRole("button", { name: "Learn this word" }));
      expect(
        (await screen.findByRole("button", { name: "In review" })).hasAttribute(
          "disabled",
        ),
      ).toBe(true);
      expect(
        send.mock.calls.filter((c) => c[1] !== "GET").map((c) => c[1]),
      ).toEqual(["POST", "PUT"]);
      expect(h.state.enqueued).toEqual([]);

      fireEvent.click(
        within(dialog).getByRole("button", { name: "Close 少佐" }),
      );
      fireEvent.click(screen.getByRole("button", { name: "Player settings" }));
      const settings = within(
        screen.getByRole("dialog", { name: "Player settings" }),
      );
      fireEvent.click(settings.getByText("Transcript display"));
      fireEvent.click(
        await settings.findByRole("checkbox", {
          name: "Show Anki export in word study",
        }),
      );
      fireEvent.click(
        settings.getByRole("button", { name: "Close Player settings" }),
      );
      fireEvent.click(screen.getByRole("button", { name: "少佐" }));
      expect(
        within(screen.getByRole("dialog", { name: "少佐" })).getByText(
          "Export to Anki",
        ),
      ).toBeTruthy();
    } finally {
      send.mockRestore();
      lookup.mockRestore();
      vi.mocked(offlineReadingDictionary.longest).mockRestore();
    }
  });

  it("retries an unavailable analyzer from Player settings", async () => {
    await mount({ selected: { ...episode, source: "daemon" } });
    fireEvent.click(screen.getByRole("button", { name: "Player settings" }));
    const settings = within(
      screen.getByRole("dialog", { name: "Player settings" }),
    );
    fireEvent.click(settings.getByText("Transcript display"));
    expect(settings.queryByRole("button", { name: "Colors" })).toBeNull();
    const retry = await settings.findByRole("button", {
      name: "Retry word tools",
    });
    h.state.annotations = {
      lang: "es",
      lines: [{ index: 0, tokens: [{ text: "hola", lemma: "hola" }] }],
    };
    fireEvent.click(retry);
    const colors = await settings.findByRole("button", { name: "Colors" });
    expect(colors).toBeTruthy();
    expect(
      settings.queryByRole("button", { name: "Retry word tools" }),
    ).toBeNull();
  });

  it("offers colors for Spanish annotations without readings", async () => {
    h.state.annotations = {
      lang: "es",
      lines: [{ index: 0, tokens: [{ text: "hola", lemma: "hola" }] }],
    };
    await mount({ selected: { ...episode, source: "daemon" } });
    fireEvent.click(screen.getByRole("button", { name: "Player settings" }));
    fireEvent.click(screen.getByText("Transcript display"));
    expect(await screen.findByRole("button", { name: "Colors" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Furigana" })).toBeNull();
  });

  it("reuses annotated words while the player controls change", async () => {
    const annotation = await import("../lib/annotation");
    const colors = vi.spyOn(annotation, "wordClass");
    try {
      h.state.annotations = {
        lang: "es",
        lines: Array.from({ length: 3 }, (_, index) => ({
          index,
          tokens: [{ text: index ? `line ${index}` : "hola", lemma: "hola" }],
        })),
      };
      await mount({ selected: { ...episode, source: "daemon" } });
      expect(colors.mock.calls.length).toBeGreaterThanOrEqual(3);
      colors.mockClear();
      fireEvent.click(screen.getByRole("button", { name: "Player settings" }));
      fireEvent.click(screen.getByText("Transcript display"));
      const toggle = await screen.findByRole("button", { name: "Colors" });
      expect(colors).not.toHaveBeenCalled();
      fireEvent.click(toggle);
      fireEvent.click(toggle);
      expect(colors.mock.calls.length).toBeGreaterThanOrEqual(3);
    } finally {
      colors.mockRestore();
    }
  });

  it("ignores stale tokens with the same cue number", async () => {
    h.state.annotations = {
      lang: "es",
      lines: [{ index: 0, tokens: [{ text: "adiós", lemma: "adiós" }] }],
    };
    await mount({ selected: { ...episode, source: "daemon" } });
    expect(screen.getByText("hola")).toBeTruthy();
    expect(screen.queryByText("adiós")).toBeNull();
  });

  it("toggles readings when a later line contains kanji", async () => {
    h.state.firstLine = "あ";
    h.state.secondLine = "猫";
    h.state.annotations = {
      lang: "ja",
      lines: [
        { index: 0, tokens: [{ text: "あ" }] },
        { index: 1, tokens: [{ text: "猫", reading: "ねこ", lemma: "猫" }] },
      ],
    };
    const { container } = await mount({
      selected: { ...episode, source: "daemon", lang: "ja" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Player settings" }));
    fireEvent.click(screen.getByText("Transcript display"));
    const toggle = await screen.findByRole("button", { name: "Furigana" });
    expect(container.querySelector("rt")?.textContent).toBe("ねこ");
    fireEvent.click(toggle);
    expect(container.querySelector("rt")).toBeNull();
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(toggle);
    expect(container.querySelector("rt")?.textContent).toBe("ねこ");
  });
});

it("shares speed and timer across settings and transport", async () => {
  h.state.lineCount = 3;
  await mount();
  fireEvent.click(screen.getByRole("button", { name: "Player settings" }));
  const settings = within(
    screen.getByRole("dialog", { name: "Player settings" }),
  );
  fireEvent.click(settings.getByText("Speed and repeat"));
  fireEvent.change(
    await settings.findByRole("combobox", { name: "Playback speed" }),
    { target: { value: "1.25" } },
  );
  fireEvent.click(settings.getByRole("button", { name: "Sleep timer" }));
  fireEvent.click(settings.getByRole("button", { name: "15 min" }));
  fireEvent.click(
    settings.getByRole("button", { name: "Close Player settings" }),
  );

  expect(
    screen.getByRole("button", { name: "Playback speed 1.25×" }),
  ).toBeTruthy();
  fireEvent.click(
    screen.getByRole("button", { name: /Sleep timer: 15:00 remaining/ }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Cancel timer" }));
  expect(screen.getByRole("button", { name: "Sleep timer" })).toBeTruthy();
});

describe("PlayerView resume points", () => {
  it(
    "Play before metadata saves nothing — " +
      "then resumes at the other device's spot",
    async () => {
      // Another device left this episode at 10:00.
      h.state.cloud.set(KEY, {
        positionMs: 600_000,
        durationMs: null,
        updatedAtMs: 1_799_999_000_000,
      });
      const { media } = await mount();
      play();
      media.at(0); // metadata not in: the element's 0 is not the listener's
      await flush();
      expect(h.state.puts).toEqual([]);
      expect(local()).toBeNull();
      media.metadata();
      expect(media.m.currentTime).toBe(600);
    },
  );

  it(
    "a hide after a pause does not re-save " +
      "the paused position with a fresh clock",
    async () => {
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
    },
  );

  it(
    "coming back to a paused player follows " +
      "a newer position from the other device",
    async () => {
      const { media } = await mount();
      media.metadata();
      play();
      media.at(900);
      fireEvent.click(screen.getByRole("button", { name: "Pause" }));
      await flush();
      // The phone moved on to 16:40 after this pause.
      h.state.cloud.set(KEY, {
        positionMs: 1_000_000,
        durationMs: null,
        updatedAtMs: Date.now() + 5_000,
      });
      setVisibility("hidden");
      setVisibility("visible");
      await flush();
      expect(media.m.currentTime).toBe(1_000);
    },
  );

  it(
    "a recovery reload's 0 is never saved, " +
      "and leaving still saves the real spot",
    async () => {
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
    },
  );

  it(
    "leaving the player flushes the last position " +
      "to the cloud (the ref is gone by then)",
    async () => {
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
    },
  );

  it(
    "a slow first open: a late answer still moves the playhead after a " +
      "quick Play, " +
      "and the 0:00 never reaches the cloud",
    async () => {
      // Second device, nothing local, cloud read slow (cold start). The
      // listener taps Play at 0:00 before the answer arrives.
      let release!: () => void;
      h.state.gate = new Promise((r) => (release = r));
      h.state.cloud.set(KEY, {
        positionMs: 600_000,
        durationMs: null,
        updatedAtMs: Date.now() - 60_000,
      });
      const { media } = await mount();
      media.metadata();
      play();
      media.at(2);
      release();
      await flush();
      expect(media.m.currentTime).toBe(600); // followed the other device
      expect(h.state.puts.every((p) => p.positionMs !== 0)).toBe(true);
      expect((h.state.cloud.get(KEY) as StoredPosition).positionMs).toBe(
        600_000,
      );
    },
  );

  it(
    "slow first open: Play 5 s, Pause, late 10:00 answer, " +
      "reopen — 10:00 survives everywhere",
    async () => {
      let release!: () => void;
      h.state.gate = new Promise((r) => (release = r));
      h.state.cloud.set(KEY, {
        positionMs: 600_000,
        durationMs: null,
        updatedAtMs: Date.now() - 60_000,
      });
      const first = await mount();
      first.media.metadata();
      play();
      first.media.at(3);
      // 5 s in: past the 3 s near-zero rule, inside the 10 s window
      first.media.at(5);
      fireEvent.click(screen.getByRole("button", { name: "Pause" }));
      await flush();
      // Nothing reached the cloud while the answer was undecided.
      expect(h.state.puts).toEqual([]);
      release();
      await flush();
      expect(first.media.m.currentTime).toBe(600); // followed
      expect((h.state.cloud.get(KEY) as StoredPosition).positionMs).toBe(
        600_000,
      );
      first.unmount();
      await flush();
      expect((h.state.cloud.get(KEY) as StoredPosition).positionMs).toBe(
        600_000,
      );
      // Reopen: the stored row matches what the screen showed.
      expect(local()?.positionMs).toBe(600_000);
      const second = await mount();
      second.media.metadata();
      await flush();
      expect(second.media.m.currentTime).toBe(600);
    },
  );

  it(
    "slow first open with the screen locked: the " +
      "keepalive flush can't beat the GET with 0:05",
    async () => {
      let release!: () => void;
      h.state.gate = new Promise((r) => (release = r));
      h.state.cloud.set(KEY, {
        positionMs: 600_000,
        durationMs: null,
        updatedAtMs: Date.now() - 60_000,
      });
      const { media } = await mount();
      media.metadata();
      play();
      media.at(3);
      media.at(5);
      // lock screen → keepalive flush while the read is pending
      setVisibility("hidden");
      document.dispatchEvent(new Event("freeze"));
      await flush();
      expect(h.state.puts).toEqual([]);
      release();
      await flush();
      expect((h.state.cloud.get(KEY) as StoredPosition).positionMs).toBe(
        600_000,
      );
      expect(media.m.currentTime).toBe(600);
    },
  );

  it(
    "when the late answer is NOT followed, " +
      "what was held back is sent once it's decided",
    async () => {
      // This device's local copy is newer than the cloud's: nothing to follow.
      h.state.storage.setItem(
        "savi.pos:cap-1",
        JSON.stringify({
          positionMs: 100_000,
          durationMs: null,
          updatedAtMs: Date.now() - 1_000,
        }),
      );
      let release!: () => void;
      h.state.gate = new Promise((r) => (release = r));
      h.state.cloud.set(KEY, {
        positionMs: 600_000,
        durationMs: null,
        updatedAtMs: Date.now() - 60_000,
      });
      const { media } = await mount();
      media.metadata();
      play();
      media.at(101);
      media.at(105);
      fireEvent.click(screen.getByRole("button", { name: "Pause" }));
      await flush();
      expect(h.state.puts).toEqual([]); // undecided: held back
      release();
      await flush();
      expect(media.m.currentTime).toBe(105); // not followed
      expect((h.state.cloud.get(KEY) as StoredPosition).positionMs).toBe(
        105_000,
      ); // and now sent
    },
  );

  it(
    "a late cloud answer never moves the playhead after a seek, " +
      "or after real listening",
    async () => {
      for (const how of ["seek", "listened"] as const) {
        cleanup();
        h.state.storage.setItem(
          "savi.pos:cap-1",
          JSON.stringify({
            positionMs: 100_000,
            durationMs: null,
            updatedAtMs: 1,
          }),
        );
        let release!: () => void;
        h.state.gate = new Promise((r) => (release = r));
        h.state.cloud.set(KEY, {
          positionMs: 1_000_000,
          durationMs: null,
          updatedAtMs: 2,
        });
        const { media } = await mount();
        media.metadata();
        expect(media.m.currentTime).toBe(100); // local copy, at once
        if (how === "seek")
          fireEvent.change(screen.getByLabelText("Seek"), {
            target: { value: "200000" },
          });
        else {
          play();
          media.at(115); // listened on past the 10 s window
        }
        const at = media.m.currentTime;
        release();
        await flush();
        expect(media.m.currentTime, how).toBe(at);
      }
    },
  );

  it("following the other device logs NOTHING as heard here", async () => {
    // Pause at 1:00, the phone sits in a pocket for 30 minutes while the
    // desktop listens on to 9:00, then the phone comes back.
    const { media } = await mount();
    media.metadata();
    play();
    media.at(60);
    fireEvent.click(screen.getByRole("button", { name: "Pause" }));
    await flush();
    const before = heard();
    vi.setSystemTime(Date.now() + 30 * 60_000);
    h.state.cloud.set(KEY, {
      positionMs: 540_000,
      durationMs: null,
      updatedAtMs: Date.now(),
    });
    setVisibility("hidden");
    setVisibility("visible");
    await flush();
    expect(media.m.currentTime).toBe(540);
    expect(heard()).toBe(before); // was ~48 lines before the re-anchor fix
  });

  it(
    "does not follow a cloud position " + "OLDER than this device's pause",
    async () => {
      const { media } = await mount();
      media.metadata();
      play();
      media.at(900);
      fireEvent.click(screen.getByRole("button", { name: "Pause" }));
      await flush();
      h.state.cloud.set(KEY, {
        positionMs: 300_000,
        durationMs: null,
        updatedAtMs: Date.now() - 60_000,
      });
      setVisibility("hidden");
      setVisibility("visible");
      await flush();
      expect(media.m.currentTime).toBe(900);
    },
  );

  it(
    "a stalled (unpaused but frozen) " +
      "player never re-saves its frozen spot",
    async () => {
      const { media } = await mount();
      media.metadata();
      play();
      media.at(100);
      media.at(101);
      await flush();
      const puts = h.state.puts.length;
      // Offline / buffering: still "playing", position stuck at 101 s for
      // minutes.
      for (let i = 0; i < 20; i++) {
        vi.setSystemTime(Date.now() + 30_000);
        media.at(101);
      }
      setVisibility("hidden");
      await flush();
      // at most the one real flush
      expect(h.state.puts.length).toBeLessThanOrEqual(puts + 1);
      expect(
        h.state.puts.slice(puts).every((p) => p.positionMs === 101_000),
      ).toBe(true);
    },
  );

  it(
    "an errored player flushes at once — a hide " +
      "minutes later can't outrank the other device",
    async () => {
      const { media } = await mount();
      media.metadata();
      play();
      media.at(300);
      media.at(301); // inside the 5 s save throttle: only the flush can send it
      media.fail(2); // network error; auto-recovery runs and fails to help
      await flush();
      // Flushed at once, before any hide.
      expect((h.state.cloud.get(KEY) as StoredPosition).positionMs).toBe(
        301_000,
      );
      const errorAt = Date.now();
      // The phone saves 10 minutes later.
      vi.setSystemTime(errorAt + 600_000);
      h.state.cloud.set(KEY, {
        positionMs: 700_000,
        durationMs: null,
        updatedAtMs: Date.now(),
      });
      setVisibility("hidden");
      await flush();
      expect((h.state.cloud.get(KEY) as StoredPosition).positionMs).toBe(
        700_000,
      );
    },
  );

  it(
    "finishing writes the start-fresh marker everywhere, " +
      "and a hide afterwards re-saves nothing",
    async () => {
      const { media } = await mount();
      media.metadata();
      play();
      media.at(1_190);
      media.end();
      await flush();
      expect((h.state.cloud.get(KEY) as StoredPosition).positionMs).toBe(0);
      expect(local()?.positionMs).toBe(0);
      const puts = h.state.puts.length;
      vi.setSystemTime(Date.now() + 60_000);
      setVisibility("hidden");
      window.dispatchEvent(new Event("pagehide"));
      await flush();
      expect(h.state.puts.length).toBe(puts);
    },
  );

  it(
    "a reload's snap back to 0 is not movement: tapping Play " +
      "on an errored player can't overwrite the other device",
    async () => {
      const { media } = await mount();
      media.metadata();
      await flush(); // cloud read settled (nothing stored): decided
      play();
      media.at(300);
      media.fail(1); // aborted: shown, not auto-recovered; flushed at 5:00 now
      await flush();
      // Ten minutes later the other device saves 9:00.
      vi.setSystemTime(Date.now() + 600_000);
      h.state.cloud.set(KEY, {
        positionMs: 540_000,
        durationMs: null,
        updatedAtMs: Date.now(),
      });
      // The user taps Play (Space → togglePlay → recoverAudio(true)): load()
      // then play() at once, so load()'s queued timeupdate sees paused=false.
      vi.setSystemTime(Date.now() + 1_000);
      fireEvent.keyDown(window, { key: " " });
      await flush();
      media.metadata(); // the reload loads, but never actually plays on
      await flush();
      setVisibility("hidden");
      window.dispatchEvent(new Event("pagehide"));
      await flush();
      expect((h.state.cloud.get(KEY) as StoredPosition).positionMs).toBe(
        540_000,
      );
    },
  );

  it(
    "the recovery guard is released even " +
      "when the reloaded play() never settles",
    async () => {
      const { media } = await mount();
      media.metadata();
      play();
      media.at(30);
      const el = h.state.audio!;
      // After the reload, play() hangs forever (a network error after
      // metadata never settles the pending promise).
      el.play = vi.fn(() => new Promise<void>(() => {}));
      media.fail(4);
      await flush();
      const loads = (el.load as ReturnType<typeof vi.fn>).mock.calls.length;
      // A user Retry must still be able to reload.
      media.fail(4); // inside the auto-retry window → shown, not auto-recovered
      await flush();
      fireEvent.click(screen.getByRole("button", { name: "Retry audio" }));
      await flush();
      expect((el.load as ReturnType<typeof vi.fn>).mock.calls.length).toBe(
        loads + 1,
      );
    },
  );

  it(
    "a provisional save from an undecided mount " +
      "doesn't outrank the cloud after reopen",
    async () => {
      // Slow first read; Play 3 s then 5 s; leave before the answer lands.
      let release!: () => void;
      h.state.gate = new Promise((r) => (release = r));
      h.state.cloud.set(KEY, {
        positionMs: 600_000,
        durationMs: null,
        updatedAtMs: Date.now() - 60_000,
      });
      const first = await mount();
      first.media.metadata();
      play();
      first.media.at(3);
      first.media.at(5);
      first.unmount();
      await flush();
      release();
      await flush();
      expect(h.state.puts).toEqual([]);
      // Reopen with a fast cloud: the other device's 10:00 still wins — the
      // 0:05 was never a decision, only a quick Play during the read.
      h.state.gate = null;
      const second = await mount();
      second.media.metadata();
      await flush();
      expect(second.media.m.currentTime).toBe(600);
      expect((h.state.cloud.get(KEY) as StoredPosition).positionMs).toBe(
        600_000,
      );
    },
  );

  it(
    "a quick Play while a refresh read is " +
      "pending can't overwrite the newer position",
    async () => {
      const { media } = await mount();
      media.metadata();
      play();
      media.at(900);
      fireEvent.click(screen.getByRole("button", { name: "Pause" }));
      await flush();
      // The other device moved on to 16:40; this tab comes back and asks again,
      // but the answer is slow.
      h.state.cloud.set(KEY, {
        positionMs: 1_000_000,
        durationMs: null,
        updatedAtMs: Date.now() + 1_000,
      });
      let release!: () => void;
      h.state.gate = new Promise((r) => (release = r));
      setVisibility("hidden");
      setVisibility("visible");
      play();
      media.at(901);
      vi.setSystemTime(Date.now() + 6_000);
      media.at(906);
      fireEvent.click(screen.getByRole("button", { name: "Pause" }));
      await flush();
      release();
      await flush();
      expect((h.state.cloud.get(KEY) as StoredPosition).positionMs).toBe(
        1_000_000,
      );
      // followed: six seconds is not a choice
      expect(media.m.currentTime).toBe(1_000);
    },
  );

  it(
    "a condensed intro skip is not listening: " +
      "a late answer is still followed",
    async () => {
      h.state.introMs = 45_000;
      setCondensedPlayback(settingsApi, true);
      let release!: () => void;
      h.state.gate = new Promise((r) => (release = r));
      h.state.cloud.set(KEY, {
        positionMs: 600_000,
        durationMs: null,
        updatedAtMs: Date.now() - 60_000,
      });
      const { media } = await mount();
      media.metadata();
      play();
      media.at(0); // the automatic skip jumps to the first dialogue at 0:45
      await flush();
      expect(media.m.currentTime).toBe(45);
      media.at(46); // one second of real listening
      release();
      await flush();
      // Followed to 10:00 — and condensed playback then skips the gap there to
      // the next line, at 10:05.
      expect(media.m.currentTime).toBe(605);
      expect((h.state.cloud.get(KEY) as StoredPosition).positionMs).toBe(
        600_000,
      );
    },
  );

  it(
    "an auto-advanced episode starts at 0, " + "whatever the cloud says late",
    async () => {
      let release!: () => void;
      h.state.gate = new Promise((r) => (release = r));
      h.state.cloud.set(KEY, {
        positionMs: 1_000_000,
        durationMs: null,
        updatedAtMs: 2,
      });
      const { media } = await mount({ autoPlay: true });
      media.metadata();
      release();
      await flush();
      expect(media.m.currentTime).toBe(0);
    },
  );

  it(
    "a late cloud answer before any " + "interaction moves the playhead once",
    async () => {
      h.state.storage.setItem(
        "savi.pos:cap-1",
        JSON.stringify({
          positionMs: 100_000,
          durationMs: null,
          updatedAtMs: 1,
        }),
      );
      let release!: () => void;
      h.state.gate = new Promise((r) => (release = r));
      h.state.cloud.set(KEY, {
        positionMs: 1_000_000,
        durationMs: null,
        updatedAtMs: 2,
      });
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
    },
  );

  it(
    "Play anchors the engagement " + "clock where playback (re)starts",
    async () => {
      // A lock-screen resume never runs the rAF loop; without this sample the
      // next screen-off tick finds no anchor and credits nothing for the gap.
      const { media } = await mount();
      media.metadata();
      media.m.currentTime = 42;
      h.state.clockSamples.length = 0;
      play();
      expect(h.state.clockSamples).toContain(42);
    },
  );

  it(
    "a seek samples the clock right " + "before AND right after the jump",
    async () => {
      const { media } = await mount();
      media.metadata();
      media.m.currentTime = 10;
      h.state.clockSamples.length = 0;
      fireEvent.change(screen.getByLabelText("Seek"), {
        target: { value: "600000" },
      });
      expect(h.state.clockSamples).toEqual([10, 600]);
    },
  );

  it("Retry re-resolves the audio URL when it never loaded", async () => {
    const src = await import("../lib/audioSource");
    const resolve = vi
      .spyOn(src, "resolveAudioUrl")
      .mockRejectedValueOnce(new Error("mint failed"));
    render(
      <PlayerView episode={episode} onBack={() => {}} onSynthesis={() => {}} />,
    );
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Retry audio" }));
    await flush();
    expect(resolve).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("button", { name: "Retry audio" })).toBeNull();
  });
});

describe(
  "PlayerView with a length the element " +
    "doesn't know yet (unindexed fragmented MP4)",
  () => {
    it(
      "a saved spot beyond what has loaded is held — " +
        "not reset to 0 — and applied once reachable",
      async () => {
        h.state.storage.setItem(
          "savi.pos:cap-1",
          JSON.stringify({
            positionMs: 600_000,
            durationMs: 1_200_000,
            updatedAtMs: Date.now() - 1_000,
          }),
        );
        const { media } = await mount();
        media.m.duration = 30; // Android Chrome: 0:30 known so far
        media.metadata();
        await flush();
        expect(media.m.currentTime).toBe(0); // can't seek there yet…
        media.at(0);
        setVisibility("hidden");
        await flush();
        // …and the wait never saves 0
        expect(local()?.positionMs).toBe(600_000);
        setVisibility("visible");
        media.grow(90);
        expect(media.m.currentTime).toBe(0);
        media.grow(700);
        await flush();
        expect(media.m.currentTime).toBe(600);
      },
    );

    it(
      "dragging past what has loaded is held and " +
        "applied when the element can get there",
      async () => {
        const { media } = await mount();
        media.m.duration = 30;
        media.metadata();
        await flush();
        fireEvent.change(screen.getByLabelText("Seek"), {
          target: { value: "900000" },
        });
        expect(media.m.currentTime).toBe(0);
        expect((screen.getByLabelText("Seek") as HTMLInputElement).value).toBe(
          "900000",
        );
        media.grow(1_000);
        await flush();
        expect(media.m.currentTime).toBe(900);
      },
    );

    it(
      "the seek bar spans the episode's " + "known length from the start",
      async () => {
        const { media } = await mount();
        media.m.duration = 30;
        media.metadata();
        await flush();
        expect((screen.getByLabelText("Seek") as HTMLInputElement).max).toBe(
          "1200000",
        );
      },
    );

    it(
      "a hold the file can never satisfy is " +
        "dropped once the whole file is read",
      async () => {
        // The library's length overstated the file (e.g. a rebuilt, shorter
        // take).
        h.state.storage.setItem(
          "savi.pos:cap-1",
          JSON.stringify({
            positionMs: 600_000,
            durationMs: 1_200_000,
            updatedAtMs: Date.now() - 1_000,
          }),
        );
        const { media } = await mount();
        media.m.duration = 30;
        media.metadata();
        media.grow(500);
        media.fullyBuffered();
        await flush();
        // Like resumePositionMs for a spot past the end: start fresh — and the
        // player is usable again (saves are no longer held back).
        play();
        media.at(10);
        vi.setSystemTime(Date.now() + 6_000); // past the 5 s save throttle
        media.at(20);
        await flush();
        expect(local()?.positionMs).toBe(20_000);
      },
    );
  },
);

describe("PlayerView Drive length", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("extends a stale duration from the opened Drive sidecar", async () => {
    const selected = { ...episode, durationMs: 10_000 };
    const source = await import("../lib/audioSource");
    const sidecar = vi.spyOn(source, "resolveSidecar");
    await mount({ selected });
    expect(
      screen.getByRole("slider", { name: "Seek" }).getAttribute("max"),
    ).toBe("1195000");
    expect(sidecar).toHaveBeenCalledExactlyOnceWith(selected);
    expect(selected.durationMs).toBe(10_000);
  });

  it("resumes and seeks when a late sidecar extends MSE length", async () => {
    h.state.stream.supported = true;
    h.state.stream.legacyDuration = true;
    const selected = { ...episode, durationMs: 20_000 };
    const source = await import("../lib/audioSource");
    const sidecar = await source.resolveSidecar(selected);
    let finish!: (value: typeof sidecar) => void;
    vi.spyOn(source, "resolveSidecar").mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    h.state.storage.setItem(
      "savi.pos:cap-1",
      JSON.stringify({
        positionMs: 120_000,
        durationMs: 1_200_000,
        updatedAtMs: Date.now() - 1000,
      }),
    );
    const { media } = await mount({ selected });
    h.state.stream.extendDuration = (ms) => media.grow(ms / 1000);
    media.m.duration = 20;
    await act(async () => {
      media.streamMetadata();
    });
    await flush();
    expect(media.m.currentTime).toBe(0);

    await act(async () => {
      finish(sidecar);
    });
    await flush();
    expect(media.m.currentTime).toBe(120);
    await act(async () => {
      fireEvent.change(screen.getByRole("slider", { name: "Seek" }), {
        target: { value: "180000" },
      });
    });
    await flush();
    expect(media.m.currentTime).toBe(180);
  });

  it.each([
    {
      label: "resumes at 0:19 when the sidecar reveals a 3:00 stream",
      legacy: true,
      durationMs: 180_000,
      userSeek: false,
      expected: 19,
    },
    {
      label: "starts fresh when the sidecar confirms the end at 0:20",
      legacy: true,
      durationMs: 20_000,
      userSeek: false,
      expected: 0,
    },
    {
      label: "keeps a user seek made before the sidecar arrives",
      legacy: true,
      durationMs: 180_000,
      userSeek: true,
      expected: 8,
    },
    {
      label: "starts fresh when the indexed end arrives before the sidecar",
      legacy: false,
      durationMs: 180_000,
      userSeek: false,
      expected: 0,
    },
    {
      label: "starts fresh when the indexed end arrives after the sidecar",
      legacy: false,
      durationMs: 180_000,
      userSeek: false,
      expected: 0,
      sidecarFirst: true,
    },
  ])(
    "$label",
    async ({ legacy, durationMs, userSeek, expected, sidecarFirst }) => {
      h.state.stream.supported = true;
      h.state.stream.legacyDuration = legacy;
      h.state.stream.declaredDurationMs = legacy ? null : 20_000;
      const selected = { ...episode, durationMs: 20_000 };
      const source = await import("../lib/audioSource");
      const sidecar = await source.resolveSidecar(selected);
      let finish!: (value: typeof sidecar) => void;
      vi.spyOn(source, "resolveSidecar").mockReturnValueOnce(
        new Promise((resolve) => {
          finish = resolve;
        }),
      );
      h.state.storage.setItem(
        "savi.pos:cap-1",
        JSON.stringify({
          positionMs: 19_000,
          durationMs,
          updatedAtMs: Date.now() - 1000,
        }),
      );

      const deliverSidecar = () =>
        act(async () => {
          finish({
            ...sidecar,
            lines: [{ ...sidecar.lines[0], endMs: durationMs }],
          });
        });
      const { media } = await mount({ selected });
      if (legacy) h.state.stream.extendDuration = (ms) => media.grow(ms / 1000);
      if (sidecarFirst) await deliverSidecar();
      media.m.duration = 20;
      await act(async () => {
        media.streamMetadata();
        media.grow(20);
      });
      expect(media.m.currentTime).toBe(0);
      if (userSeek) {
        await act(async () => {
          fireEvent.change(screen.getByRole("slider", { name: "Seek" }), {
            target: { value: "8000" },
          });
        });
        expect(media.m.currentTime).toBe(8);
      }

      if (!sidecarFirst) await deliverSidecar();
      expect(media.m.currentTime).toBe(expected);
      expect(
        screen.getByRole("slider", { name: "Seek" }).getAttribute("max"),
      ).toBe(String(legacy ? durationMs : 20_000));
    },
  );

  it("bounds an in-flight scrub when the Drive index arrives", async () => {
    h.state.stream.supported = true;
    let releaseIndex!: () => void;
    h.state.stream.startGate = new Promise<void>((resolve) => {
      releaseIndex = resolve;
    });

    const { media } = await mount({
      selected: { ...episode, durationMs: 20_000 },
    });
    const seek = screen.getByRole("slider", { name: "Seek" });
    expect(seek.getAttribute("max")).toBe("1195000");
    fireEvent.pointerDown(seek);
    fireEvent.change(seek, { target: { value: "120000" } });

    h.state.stream.declaredDurationMs = 20_000;
    await act(async () => {
      releaseIndex();
    });
    expect(seek.getAttribute("max")).toBe("20000");
    media.m.duration = 20;
    await act(async () => {
      media.streamMetadata();
      fireEvent.pointerUp(seek);
    });
    expect(media.m.currentTime).toBe(20);
  });

  const mountBeforeDriveIndex = async () => {
    h.state.stream.supported = true;
    let releaseIndex!: () => void;
    h.state.stream.startGate = new Promise<void>((resolve) => {
      releaseIndex = resolve;
    });
    const selected = { ...episode, durationMs: 20_000 };
    const source = await import("../lib/audioSource");
    const sidecar = await source.resolveSidecar(selected);
    vi.spyOn(source, "resolveSidecar").mockResolvedValue({
      ...sidecar,
      lines: [{ ...sidecar.lines[0], endMs: 180_000 }],
    });
    return { ...(await mount({ selected })), selected, releaseIndex };
  };

  it.each([
    { label: "clamps a queued keyboard seek", newerMs: null, expected: 20 },
    { label: "keeps the newer keyboard seek", newerMs: 8_000, expected: 8 },
    {
      label: "clamps a seek held by an already-ready element",
      newerMs: null,
      expected: 20,
      readyFirst: true,
    },
  ])(
    "$label when the Drive index arrives",
    async ({ newerMs, expected, readyFirst }) => {
      const { media, releaseIndex } = await mountBeforeDriveIndex();
      const seek = screen.getByRole("slider", { name: "Seek" });
      expect(seek.getAttribute("max")).toBe("180000");
      fireEvent.change(seek, { target: { value: "120000" } });
      if (newerMs !== null) {
        fireEvent.change(seek, { target: { value: String(newerMs) } });
      }
      media.m.duration = 20;
      if (readyFirst) {
        await act(async () => {
          media.streamMetadata();
        });
      }
      expect(media.m.currentTime).toBe(0);

      h.state.stream.declaredDurationMs = 20_000;
      await act(async () => {
        releaseIndex();
      });
      await act(async () => {
        if (readyFirst) media.grow(20);
        else media.streamMetadata();
      });
      expect(media.m.currentTime).toBe(expected);
    },
  );

  it("does not apply a queued seek to a different Drive capture", async () => {
    const { media, releaseIndex, rerender, selected } =
      await mountBeforeDriveIndex();
    fireEvent.change(screen.getByRole("slider", { name: "Seek" }), {
      target: { value: "120000" },
    });

    h.state.stream.startGate = null;
    h.state.stream.declaredDurationMs = 20_000;
    await act(async () => {
      rerender(
        <PlayerView
          episode={{ ...selected, captureId: "other-capture" }}
          onBack={() => {}}
          onSynthesis={() => {}}
        />,
      );
    });
    media.m.duration = 20;
    await act(async () => {
      releaseIndex();
      media.streamMetadata();
    });
    expect(media.m.currentTime).toBe(0);
  });

  it("keeps a local estimate longer than the transcript", async () => {
    const selected = {
      ...episode,
      source: "daemon" as const,
      durationMs: 10_000,
    };
    const source = await import("../lib/audioSource");
    const sidecar = await source.resolveSidecar(selected);
    vi.spyOn(source, "resolveSidecar").mockResolvedValueOnce({
      ...sidecar,
      lines: sidecar.lines.slice(0, 1),
    });
    await mount({ selected });
    expect(
      screen.getByRole("slider", { name: "Seek" }).getAttribute("max"),
    ).toBe("10000");
  });

  it("extends a short local estimate to the transcript end", async () => {
    await mount({
      selected: { ...episode, source: "daemon", durationMs: 10_000 },
    });
    expect(
      screen.getByRole("slider", { name: "Seek" }).getAttribute("max"),
    ).toBe("1195000");
  });
});

describe("PlayerView over the streaming player", () => {
  const stream = h.state.stream;

  it(
    "streams when the browser can — no <audio src>, " +
      "the library's length handed over",
    async () => {
      stream.supported = true;
      const src = await import("../lib/audioSource");
      const resolve = vi.spyOn(src, "resolveAudioUrl");
      await mount();
      expect(stream.instances).toHaveLength(1);
      expect(stream.instances[0].opts.knownDurationMs).toBe(1_200_000);
      expect(h.state.audio!.getAttribute("src")).toBeNull();
      expect(resolve).not.toHaveBeenCalled();
    },
  );

  it(
    "a file that can't be streamed (plain " + "MP4) plays through <audio src>",
    async () => {
      stream.supported = true;
      stream.startResult = false;
      await mount();
      expect(stream.destroyed).toBe(1);
      expect(h.state.audio!.getAttribute("src")).toBe("blob:episode");
    },
  );

  it(
    "a stream that can't even start (head fetch failed) falls back too, " +
      "rather than showing an error",
    async () => {
      stream.supported = true;
      stream.startResult = "throw";
      await mount();
      expect(h.state.audio!.getAttribute("src")).toBe("blob:episode");
      expect(screen.queryByText(/Audio failed to load/)).toBeNull();
    },
  );

  it(
    "recovery restarts the stream instead " + "of load()-ing a MediaSource URL",
    async () => {
      stream.supported = true;
      const { media } = await mount();
      media.metadata();
      play();
      media.at(300);
      media.fail(4); // auto-recovers
      await flush();
      expect(stream.restarts).toBe(1);
      expect(h.state.audio!.load).not.toHaveBeenCalled();
      // The reload restores where the listener was.
      media.metadata();
      await flush();
      expect(media.m.currentTime).toBe(300);
    },
  );

  it("Retry on a failed stream restarts it too", async () => {
    stream.supported = true;
    const { media } = await mount();
    media.metadata();
    play();
    media.at(30);
    media.fail(4); // auto-recovery: the first restart
    await flush();
    media.fail(4); // inside the auto-retry window: shown, with Retry
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Retry audio" }));
    await flush();
    expect(stream.restarts).toBe(2);
  });

  it(
    "a stream that keeps failing falls back to <audio src> at the same spot, " +
      "still playing",
    async () => {
      stream.supported = true;
      const { media } = await mount();
      media.metadata();
      play();
      media.at(300);
      await act(async () =>
        stream.instances[0].opts.onFatal(new Error("offline")),
      );
      await flush();
      expect(stream.destroyed).toBe(1);
      expect(h.state.audio!.getAttribute("src")).toBe("blob:episode");
      media.metadata(); // the plain file loads
      await flush();
      expect(media.m.currentTime).toBe(300);
      expect(h.state.audio!.play).toHaveBeenCalled();
    },
  );
});

describe("PlayerView seek bar: scrub, then commit", () => {
  const seekBar = () => screen.getByLabelText("Seek") as HTMLInputElement;

  it.each(["pause", "timeupdate"])(
    "shows the settled position on a batched background %s",
    async (event) => {
      const { media, container } = await mount();
      const audio = container.querySelector("audio")!;
      act(() => media.metadata());
      if (event === "pause") play();
      act(() => {
        setVisibility("hidden");
        media.at(10);
      });
      expect(seekBar().value).toBe("10000");

      // A suspended WebView can deliver several seconds of playback in
      // one turn. A paused status refresh may have no preceding play event.
      media.m.currentTime = 14.321;
      media.m.paused = true;
      if (event === "pause") fireEvent.pause(audio);
      else fireEvent.timeUpdate(audio);
      act(() => setVisibility("visible"));
      await flush();

      const bar = seekBar();
      expect(bar.value).toBe("14321");
      expect(bar.previousElementSibling?.textContent).toBe("0:14");
      expect(screen.getByRole("button", { name: "Play" })).toBeTruthy();
    },
  );

  it("still throttles the clock while playing", async () => {
    const { media, container } = await mount();
    act(() => media.metadata());
    play();
    act(() => media.at(10));
    media.m.currentTime = 10.05;
    fireEvent.timeUpdate(container.querySelector("audio")!);
    expect(seekBar().value).toBe("10000");
    act(() => media.at(10.2));
    expect(seekBar().value).toBe("10200");
  });

  it(
    "dragging only previews; the audio seeks ONCE, " +
      "on release, to where the finger let go",
    async () => {
      const { media } = await mount();
      media.metadata();
      play();
      media.at(2);
      // reanchoredSeek samples the clock twice per seek
      h.state.clockSamples.length = 0;
      fireEvent.pointerDown(seekBar());
      // The finger lands near the knob, then slides to the middle.
      for (const ms of [0, 225_000, 611_000, 589_000, 900_000]) {
        fireEvent.change(seekBar(), { target: { value: String(ms) } });
      }
      expect(media.m.currentTime).toBe(2); // nothing seeked yet — not even to 0
      expect(h.state.clockSamples).toEqual([]);
      expect(seekBar().value).toBe("900000"); // but the bar follows the finger
      fireEvent.pointerUp(seekBar());
      expect(media.m.currentTime).toBe(900);
      expect(h.state.clockSamples).toHaveLength(2); // one seek
    },
  );

  it(
    "playback updates never pull the " + "knob out from under the finger",
    async () => {
      const { media } = await mount();
      media.metadata();
      play();
      media.at(2);
      fireEvent.pointerDown(seekBar());
      fireEvent.change(seekBar(), { target: { value: "900000" } });
      media.at(3); // the episode keeps playing while you drag
      media.at(4);
      await flush();
      expect(seekBar().value).toBe("900000");
    },
  );

  it("a cancelled touch restores the playback position", async () => {
    const { media } = await mount();
    media.metadata();
    fireEvent.pointerDown(seekBar());
    fireEvent.change(seekBar(), { target: { value: "600000" } });
    fireEvent.pointerCancel(seekBar());
    expect(media.m.currentTime).toBe(0);
    expect(seekBar().value).toBe("0");
  });

  it("keyboard steps (no pointer) seek at once", async () => {
    const { media } = await mount();
    media.metadata();
    fireEvent.change(seekBar(), { target: { value: "30000" } });
    expect(media.m.currentTime).toBe(30);
  });
});

describe("PlayerView: a seek made while the episode is still opening", () => {
  it(
    "wins over the saved resume point, " +
      "even when durationchange fires before loadedmetadata",
    async () => {
      // Reproduced in real Chrome over the streaming player: the held seek was
      // applied on durationchange, then loadedmetadata saw nothing held and
      // restored the saved spot over it.
      h.state.storage.setItem(
        "savi.pos:cap-1",
        JSON.stringify({
          positionMs: 300_000,
          durationMs: 1_200_000,
          updatedAtMs: Date.now() - 1_000,
        }),
      );
      const { media } = await mount();
      const sets: number[] = [];
      const el = h.state.audio!;
      const desc = Object.getOwnPropertyDescriptor(el, "currentTime")!;
      Object.defineProperty(el, "currentTime", {
        get: desc.get,
        set: (v: number) => {
          sets.push(v);
          desc.set!.call(el, v);
        },
        configurable: true,
      });
      fireEvent.change(screen.getByLabelText("Seek"), {
        target: { value: "900000" },
      });
      media.streamMetadata();
      await flush();
      expect(media.m.currentTime).toBe(900);
      expect(sets).not.toContain(300); // never even visited the resume point
    },
  );

  it("without a saved spot, it lands there too", async () => {
    const { media } = await mount();
    fireEvent.change(screen.getByLabelText("Seek"), {
      target: { value: "900000" },
    });
    media.streamMetadata();
    await flush();
    expect(media.m.currentTime).toBe(900);
  });
});

describe(
  "PlayerView: the bar shows the seek " +
    "target until the element confirms it",
  () => {
    const seekBar = () => screen.getByLabelText("Seek") as HTMLInputElement;

    it(
      "an engine that reports 0 while a seek is " +
        "pending doesn't drag the bar back to 0:00",
      async () => {
        // What a phone browser does over the stream: right after the seek,
        // before the target's audio has arrived, currentTime still reads 0.
        const { media } = await mount();
        media.metadata();
        fireEvent.change(seekBar(), { target: { value: "900000" } });
        media.at(0); // timeupdate, reading 0
        media.at(0);
        await flush();
        expect(seekBar().value).toBe("900000");
        expect(screen.getByText("15:00")).toBeTruthy();
        // The element lands; from then on the bar follows it again.
        media.at(900.5);
        media.at(905);
        await flush();
        expect(seekBar().value).toBe("905000");
      },
    );

    it(
      "the same while playing: the bar holds the target, " +
        "then follows playback from it",
      async () => {
        const { media } = await mount();
        media.metadata();
        play();
        media.at(2);
        fireEvent.change(seekBar(), { target: { value: "600000" } });
        media.at(2.1); // stale reading before the seek lands
        await flush();
        expect(seekBar().value).toBe("600000");
        media.at(601);
        await flush();
        expect(seekBar().value).toBe("601000");
      },
    );

    it(
      "if playback clearly runs from somewhere else, " +
        "the bar tells the truth",
      async () => {
        // A seek the engine refused: audio plays on from where it was. Showing
        // the target forever would be a lie.
        const { media } = await mount();
        media.metadata();
        play();
        fireEvent.change(seekBar(), { target: { value: "600000" } });
        // steadily advancing, nowhere near 600
        for (const t of [3, 6, 9, 12]) media.at(t);
        await flush();
        expect(Number(seekBar().value)).toBeLessThan(20_000);
      },
    );
  },
);

describe("PlayerView: PR #84 review at bcbb7e6", () => {
  it(
    "a failed cloud read is not a decision: reopening never " +
      "pushes the provisional 0:05 over the cloud's 10:00",
    async () => {
      // Leave a provisional 0:05 behind: slow first read, Play, leave.
      let release!: () => void;
      h.state.gate = new Promise((r) => (release = r));
      h.state.cloud.set(KEY, {
        positionMs: 600_000,
        durationMs: null,
        updatedAtMs: Date.now() - 60_000,
      });
      const first = await mount();
      first.media.metadata();
      play();
      first.media.at(3);
      first.media.at(5);
      first.unmount();
      await flush();
      release();
      await flush();
      expect(local()?.provisional).toBeTruthy();
      // Reopen with GET failing while PUT works.
      h.state.gate = null;
      h.state.getFails = true;
      // Timers too now (beforeEach fakes only Date), to drive the retry.
      const t = Date.now();
      vi.useRealTimers();
      vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
      vi.setSystemTime(t);
      const second = await mount();
      second.media.metadata();
      await flush();
      expect(h.state.puts).toEqual([]); // was a 5,000 ms PUT
      expect((h.state.cloud.get(KEY) as StoredPosition).positionMs).toBe(
        600_000,
      );
      expect(local()?.provisional).toBeTruthy(); // still undecided
      // Asked again; once the cloud answers, the decision is the real one.
      h.state.getFails = false;
      await act(() => vi.advanceTimersByTimeAsync(3_000));
      await flush();
      expect(second.media.m.currentTime).toBe(600);
      expect((h.state.cloud.get(KEY) as StoredPosition).positionMs).toBe(
        600_000,
      );
    },
  );

  it(
    "a newer cloud answer replaces a held automatic " +
      "restore (element knows only 0:30 yet)",
    async () => {
      // This device saved 5:00 a while ago; the other device has 10:00 since.
      h.state.storage.setItem(
        "savi.pos:cap-1",
        JSON.stringify({
          positionMs: 300_000,
          durationMs: 1_200_000,
          updatedAtMs: Date.now() - 60_000,
        }),
      );
      let release!: () => void;
      h.state.gate = new Promise((r) => (release = r));
      h.state.cloud.set(KEY, {
        positionMs: 600_000,
        durationMs: null,
        updatedAtMs: Date.now() - 1_000,
      });
      const { media } = await mount();
      media.m.duration = 30; // native <audio src> over an unindexed file
      media.metadata();
      await flush();
      expect(media.m.currentTime).toBe(0); // 5:00 held
      release();
      await flush();
      media.grow(1_000);
      await flush();
      expect(media.m.currentTime).toBe(600); // was 300
      play();
      media.at(601);
      vi.setSystemTime(Date.now() + 6_000);
      media.at(606);
      fireEvent.click(screen.getByRole("button", { name: "Pause" }));
      await flush();
      expect((h.state.cloud.get(KEY) as StoredPosition).positionMs).toBe(
        606_000,
      ); // was 306,000
    },
  );

  it(
    "…but never replaces a seek the " + "listener made that is still held",
    async () => {
      let release!: () => void;
      h.state.gate = new Promise((r) => (release = r));
      h.state.cloud.set(KEY, {
        positionMs: 600_000,
        durationMs: null,
        updatedAtMs: Date.now() - 1_000,
      });
      const { media } = await mount();
      media.m.duration = 30;
      media.metadata();
      await flush();
      fireEvent.change(screen.getByLabelText("Seek"), {
        target: { value: "900000" },
      }); // held
      release();
      await flush();
      media.grow(1_000);
      await flush();
      expect(media.m.currentTime).toBe(900);
    },
  );

  it(
    "another account's local row on this device neither " +
      "resumes here nor reaches this account's cloud",
    async () => {
      // Account A listened to 10:00 on this shared device.
      positions.setUser("user-a");
      const a = await mount();
      a.media.metadata();
      await flush();
      play();
      a.media.at(600);
      fireEvent.click(screen.getByRole("button", { name: "Pause" }));
      await flush();
      a.unmount();
      await flush();
      // B signs in; B's cloud has 2:00 for the same capture.
      positions.setUser("user-b");
      h.state.cloud.clear();
      h.state.puts.length = 0;
      h.state.cloud.set(KEY, {
        positionMs: 120_000,
        durationMs: null,
        updatedAtMs: Date.now() - 3_600_000,
      });
      const b = await mount();
      b.media.metadata();
      await flush();
      expect(b.media.m.currentTime).toBe(120); // was 600
      play();
      b.media.at(121);
      vi.setSystemTime(Date.now() + 6_000);
      b.media.at(125);
      fireEvent.click(screen.getByRole("button", { name: "Pause" }));
      await flush();
      // was 605,000
      expect(h.state.puts.every((p) => p.positionMs < 600_000)).toBe(true);
      expect((h.state.cloud.get(KEY) as StoredPosition).positionMs).toBe(
        125_000,
      );
    },
  );

  it(
    "the full-episode blob URL from a " +
      "mid-stream fallback is released on unmount",
    async () => {
      h.state.stream.supported = true;
      const src = await import("../lib/audioSource");
      const revoke = vi.fn();
      vi.spyOn(src, "resolveAudioUrl").mockResolvedValue({
        url: "blob:fallback",
        revoke,
      });
      const { media, unmount } = await mount();
      media.metadata();
      play();
      media.at(300);
      await act(async () =>
        h.state.stream.instances[0].opts.onFatal(new Error("offline")),
      );
      await flush();
      expect(h.state.audio!.getAttribute("src")).toBe("blob:fallback");
      expect(revoke).not.toHaveBeenCalled(); // still playing it
      unmount();
      expect(revoke).toHaveBeenCalledTimes(1); // was 0
    },
  );
});

function armSleepTimer() {
  fireEvent.click(screen.getByRole("button", { name: "Sleep timer" }));
  fireEvent.click(screen.getByRole("button", { name: "5 min" }));
}

for (const fallback of [false, true]) {
  const path = fallback ? "stream fallback" : "token recovery";
  it(`expiry stops pending ${path} until explicit Play`, async () => {
    h.state.stream.supported = fallback;
    const { media } = await mount();
    media.metadata();
    play();
    armSleepTimer();
    const audio = h.state.audio!;
    act(() => {
      // Expire before the source/token promise continuation can run.
      if (fallback) {
        h.state.stream.instances[0].opts.onFatal(new Error("offline"));
      } else media.fail();
      vi.setSystemTime(Date.now() + 301_000);
      window.dispatchEvent(new Event("pageshow"));
    });
    await flush();
    act(() => media.metadata());
    expect(audio.play).toHaveBeenCalledOnce();
    expect(media.m.paused).toBe(true);
    play();
    expect(media.m.paused).toBe(false);
  });
}

it("sleep cancels an episode end waiting for the library", async () => {
  const { media, rerender } = await mount({ queueLoading: true });
  media.metadata();
  play();
  armSleepTimer();
  act(() => {
    media.end();
    vi.setSystemTime(Date.now() + 301_000);
    window.dispatchEvent(new Event("pageshow"));
  });
  await flush();
  const onEnded = vi.fn();
  rerender(
    <PlayerView
      episode={episode}
      onBack={() => {}}
      onSynthesis={() => {}}
      onEnded={onEnded}
    />,
  );
  expect(onEnded).not.toHaveBeenCalled();
});

it("explicit Play supersedes an overdue suspended timer", async () => {
  const { media } = await mount();
  media.metadata();
  armSleepTimer();
  vi.setSystemTime(Date.now() + 301_000);
  play();
  fireEvent.timeUpdate(h.state.audio!);
  expect(media.m.paused).toBe(false);
  expect(screen.getByRole("button", { name: "Sleep timer" })).toBeTruthy();
});

it("timer interruption of pending Play is a normal stop", async () => {
  const { media } = await mount();
  media.metadata();
  armSleepTimer();
  const audio = h.state.audio!;
  vi.mocked(audio.play).mockImplementationOnce(() => {
    media.m.paused = false;
    return new Promise<void>((_, reject) => {
      audio.addEventListener(
        "pause",
        () => reject(new DOMException("Interrupted", "AbortError")),
        { once: true },
      );
    });
  });
  vi.setSystemTime(Date.now() + 299_999);
  play();
  vi.setSystemTime(Date.now() + 2);
  fireEvent.play(audio);
  await flush();
  expect(media.m.paused).toBe(true);
  expect(
    screen.getByText("Sleep timer finished. Playback paused."),
  ).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Retry audio" })).toBeNull();
  play();
  expect(media.m.paused).toBe(false);
});

it("reports a genuine Play failure with an armed timer", async () => {
  const { media } = await mount();
  media.metadata();
  armSleepTimer();
  vi.mocked(h.state.audio!.play).mockRejectedValueOnce(
    new DOMException("Blocked", "NotAllowedError"),
  );
  play();
  await flush();
  expect(screen.getByRole("button", { name: "Retry audio" })).toBeTruthy();
});

async function queueFallbackPlay(handoff?: PlaybackHandoff) {
  h.state.stream.supported = true;
  const { media } = await mount({ handoff });
  media.metadata();
  play();
  armSleepTimer();
  const audio = h.state.audio!;
  act(() => {
    h.state.stream.instances[0].opts.onFatal(new Error("offline"));
    vi.setSystemTime(Date.now() + 301_000);
    window.dispatchEvent(new Event("pageshow"));
  });
  play();
  expect(audio.play).toHaveBeenCalledOnce();
  await flush();
  return { audio, media };
}

it("retains a new Play while the fallback source is pending", async () => {
  const { audio, media } = await queueFallbackPlay();
  act(() => media.metadata());
  expect(audio.play).toHaveBeenCalledTimes(2);
  expect(media.m.paused).toBe(false);
});

it("cancels queued Play even after a late pause from the stream", async () => {
  const { audio, media } = await queueFallbackPlay();
  fireEvent.pause(audio);
  fireEvent.click(screen.getByRole("button", { name: "Pause" }));
  act(() => media.metadata());
  expect(audio.play).toHaveBeenCalledOnce();
  expect(media.m.paused).toBe(true);
});

it("a recap cancels playback queued on a stalled episode", async () => {
  const handoff = new PlaybackHandoff();
  const { audio, media } = await queueFallbackPlay(handoff);
  act(() => handoff.playRecap());
  act(() => media.metadata());
  expect(audio.play).toHaveBeenCalledOnce();
  expect(media.m.paused).toBe(true);
});

it("returns to Play after a blocked fallback resume", async () => {
  const { audio, media } = await queueFallbackPlay();
  vi.mocked(audio.play).mockRejectedValueOnce(
    new DOMException("Gesture required", "NotAllowedError"),
  );
  act(() => media.metadata());
  await flush();
  expect(screen.getByRole("button", { name: "Retry audio" })).toBeTruthy();
  play();
  expect(media.m.paused).toBe(false);
  expect(screen.queryByRole("button", { name: "Retry audio" })).toBeNull();
});

it("ignores a queued timer pause after a fresh Play", async () => {
  const { media } = await mount();
  media.metadata();
  play();
  armSleepTimer();
  vi.setSystemTime(Date.now() + 301_000);
  fireEvent.timeUpdate(h.state.audio!);
  play();
  fireEvent.pause(h.state.audio!);
  expect(screen.getByRole("button", { name: "Pause" })).toBeTruthy();
  expect(media.m.paused).toBe(false);
});

for (const activation of ["keyboard Escape", "keyboard preset", "pointer"]) {
  it(`arrow keys seek after ${activation} closes the timer`, async () => {
    const { container, media } = await mount();
    act(() => {
      media.metadata();
      media.at(1);
    });
    const trigger = screen.getByRole("button", { name: "Sleep timer" });
    trigger.focus();
    fireEvent.click(trigger);
    const preset = screen.getByRole("button", { name: "5 min" });
    preset.focus();
    fireEvent.keyDown(preset, { key: "ArrowRight" });
    expect(media.m.currentTime).toBe(1);
    if (activation === "keyboard Escape")
      fireEvent.keyDown(preset, { key: "Escape" });
    else fireEvent.click(preset, { detail: activation === "pointer" ? 1 : 0 });

    const focused =
      activation === "pointer"
        ? screen.getByRole("button", { name: /^Play$/ })
        : trigger;
    expect(document.activeElement).toBe(focused);
    expect(
      screen.queryByRole("group", { name: "Sleep timer options" }),
    ).toBeNull();
    const scrubber = container.querySelector("input[type=range]")!;
    fireEvent.keyDown(scrubber, { key: "ArrowRight" });
    expect(media.m.currentTime).toBe(1);
    if (activation !== "pointer") {
      fireEvent.keyDown(trigger, { key: "ArrowRight", altKey: true });
      fireEvent.keyDown(trigger, { key: " " });
      fireEvent.keyDown(trigger, { key: "Enter" });
      expect(media.m.currentTime).toBe(1);
      expect(media.m.paused).toBe(true);
    }
    fireEvent.keyDown(focused, { key: "ArrowRight" });
    expect(media.m.currentTime).toBe(11);
    fireEvent.keyDown(focused, { key: "ArrowLeft" });
    expect(media.m.currentTime).toBe(1);
  });
}

for (const fallback of [false, true]) {
  for (const overdue of [false, true]) {
    const path = fallback ? "stream fallback" : "token recovery";
    const outcome = overdue ? "stays paused after" : "resumes before";
    it(`${path} ${outcome} an unsampled deadline`, async () => {
      h.state.stream.supported = fallback;
      const { media } = await mount();
      act(() => media.metadata());
      play();
      armSleepTimer();
      const audio = h.state.audio!;
      if (overdue && !fallback) {
        // load() already paused the element, so pause() emits no event.
        vi.mocked(audio.pause).mockImplementationOnce(() => {
          expect(audio.paused).toBe(true);
        });
      }
      act(() => {
        if (fallback) {
          h.state.stream.instances[0].opts.onFatal(new Error("offline"));
        } else media.fail();
        vi.setSystemTime(Date.now() + (overdue ? 301_000 : 299_000));
      });
      await flush();
      if (fallback) act(() => media.metadata());
      await flush();
      expect(audio.play).toHaveBeenCalledTimes(overdue ? 1 : 2);
      expect(media.m.paused).toBe(overdue);
      if (overdue) {
        expect(
          screen.getByText("Sleep timer finished. Playback paused."),
        ).toBeTruthy();
        play();
        expect(media.m.paused).toBe(false);
      }
    });
  }
}

it.each([
  {
    name: "Play survives a late timer pause during recovery",
    startedPlaying: true,
    pauseAgain: false,
  },
  {
    name: "Pause supersedes Play during recovery",
    startedPlaying: true,
    pauseAgain: true,
  },
  {
    name: "Play resumes a recovery that started while paused",
    startedPlaying: false,
    pauseAgain: false,
  },
])("Media Session $name", async ({ startedPlaying, pauseAgain }) => {
  const source = await import("../lib/audioSource");
  let releaseToken!: () => void;
  const token = new Promise<boolean>((resolve) => {
    releaseToken = () => resolve(true);
  });
  const prime = vi
    .spyOn(source, "primeServiceWorkerToken")
    .mockReturnValueOnce(token);
  const { handlers } = mockMediaSession();
  try {
    const { media } = await mount();
    act(() => media.metadata());
    if (startedPlaying) play();
    armSleepTimer();
    const audio = h.state.audio!;
    vi.mocked(audio.pause).mockImplementation(() => {
      media.m.paused = true;
    });
    act(() => {
      media.fail();
      vi.setSystemTime(Date.now() + 301_000);
      window.dispatchEvent(new Event("pageshow"));
    });
    expect(prime).toHaveBeenCalledOnce();
    expect(audio.load).not.toHaveBeenCalled();
    act(() => handlers.get("play")!({ action: "play" }));
    if (pauseAgain) act(() => handlers.get("pause")!({ action: "pause" }));
    fireEvent.pause(audio);
    releaseToken();
    await flush();
    expect(audio.play).toHaveBeenCalledTimes(
      Number(startedPlaying) + Number(!pauseAgain),
    );
    expect(media.m.paused).toBe(pauseAgain);
  } finally {
    cleanup();
    Reflect.deleteProperty(navigator, "mediaSession");
    prime.mockRestore();
  }
});

it.each([
  { action: "Play", pauseAgain: false },
  { action: "Pause", pauseAgain: true },
])(
  "the on-screen $action intent survives Retry finishing",
  async ({ pauseAgain }) => {
    const source = await import("../lib/audioSource");
    let releaseToken!: () => void;
    const token = new Promise<boolean>((resolve) => {
      releaseToken = () => resolve(true);
    });
    const prime = vi
      .spyOn(source, "primeServiceWorkerToken")
      .mockReturnValueOnce(token);
    try {
      const { media } = await mount();
      act(() => media.metadata());
      const audio = h.state.audio!;
      vi.mocked(audio.play).mockRejectedValueOnce(
        new DOMException("Gesture required", "NotAllowedError"),
      );
      play();
      await flush();
      expect(media.m.error).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Retry audio" }));
      expect(prime).toHaveBeenCalledOnce();
      expect(audio.load).not.toHaveBeenCalled();

      play();
      expect(media.m.paused).toBe(false);
      if (pauseAgain) {
        vi.mocked(audio.pause).mockImplementationOnce(() => {
          media.m.paused = true;
        });
        fireEvent.click(screen.getByRole("button", { name: "Pause" }));
        expect(media.m.paused).toBe(true);
        fireEvent.pause(audio);
      }

      releaseToken();
      await flush();
      expect(audio.load).toHaveBeenCalledOnce();
      expect(audio.play).toHaveBeenCalledTimes(pauseAgain ? 2 : 3);
      expect(media.m.paused).toBe(pauseAgain);
    } finally {
      prime.mockRestore();
    }
  },
);

it.each([
  { deadline: "active", overdue: false },
  { deadline: "overdue", overdue: true },
])(
  "Pause during automatic media recovery preserves an $deadline sleep deadline",
  async ({ overdue }) => {
    const source = await import("../lib/audioSource");
    let releaseToken!: () => void;
    const token = new Promise<boolean>((resolve) => {
      releaseToken = () => resolve(true);
    });
    const prime = vi
      .spyOn(source, "primeServiceWorkerToken")
      .mockReturnValueOnce(token);
    try {
      const { media } = await mount();
      act(() => media.metadata());
      play();
      armSleepTimer();
      act(() => media.fail());
      const audio = h.state.audio!;
      expect(audio.error?.code).toBe(4);
      expect(prime).toHaveBeenCalledOnce();
      expect(audio.load).not.toHaveBeenCalled();

      if (overdue) vi.setSystemTime(Date.now() + 301_000);
      fireEvent.click(screen.getByRole("button", { name: "Pause" }));
      const timerStillArmed =
        screen.queryByRole("button", { name: /Sleep timer: .* remaining/ }) !==
        null;
      releaseToken();
      await flush();

      expect(audio.load).toHaveBeenCalledOnce();
      expect(audio.play).toHaveBeenCalledOnce();
      expect(media.m.paused).toBe(true);
      expect(timerStillArmed).toBe(true);
      if (overdue) {
        expect(
          screen.getByText("Sleep timer finished. Playback paused."),
        ).toBeTruthy();
      } else {
        expect(
          screen.getByRole("button", { name: /Sleep timer: .* remaining/ }),
        ).toBeTruthy();
      }
      play();
      expect(audio.play).toHaveBeenCalledTimes(2);
      expect(media.m.paused).toBe(false);
    } finally {
      prime.mockRestore();
    }
  },
);

it.each(["Retry audio", "Play", "Space"])(
  "%s stays available after a visible media failure",
  async (action) => {
    const { media } = await mount();
    act(() => media.metadata());
    play();
    act(() => media.fail(1));
    const audio = h.state.audio!;
    expect(audio.error?.code).toBe(1);
    expect(screen.getByRole("button", { name: "Play" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry audio" })).toBeTruthy();

    if (action === "Space") fireEvent.keyDown(window, { key: " " });
    else fireEvent.click(screen.getByRole("button", { name: action }));
    await flush();
    expect(audio.load).toHaveBeenCalledOnce();
    expect(audio.play).toHaveBeenCalledTimes(action === "Retry audio" ? 1 : 2);
    expect(media.m.paused).toBe(action === "Retry audio");
    if (action === "Retry audio") play();
    expect(media.m.paused).toBe(false);
  },
);

it("saves the final compact position before dismissal", async () => {
  const view = await mount();
  const { media } = view;
  const audio = h.state.audio!;
  const props = { episode, onBack: () => {}, onSynthesis: () => {} };
  media.metadata();
  play();
  act(() => media.at(13.2));

  view.rerender(<PlayerView {...props} minimized onDismiss={view.unmount} />);
  expect(view.container.querySelector("audio")).toBe(audio);
  expect(media.m.paused).toBe(false);

  // The browser delivers pause asynchronously, after this view disappears.
  audio.pause = vi.fn(() => {
    media.m.paused = true;
    queueMicrotask(() => audio.dispatchEvent(new Event("pause")));
  });
  media.m.currentTime = 13.75;
  fireEvent.click(screen.getByRole("button", { name: "Close the player" }));
  expect(media.m.paused).toBe(true);
  expect(local()?.positionMs).toBe(13_750);
});

it("hands playback to Review and waits for Play after leaving", async () => {
  const view = await mount();
  const { media } = view;
  const props = { episode, onBack: () => {}, onSynthesis: () => {} };
  media.metadata();
  play();
  view.rerender(<PlayerView {...props} minimized competingAudio />);
  expect(media.m.paused).toBe(true);
  const disabled = screen.getByRole<HTMLButtonElement>("button", {
    name: "Playback paused during Review",
  });
  expect(disabled.disabled).toBe(true);

  view.rerender(<PlayerView {...props} minimized />);
  expect(media.m.paused).toBe(true);
  play();
  expect(media.m.paused).toBe(false);
});

function mockMediaSession() {
  const handlers = new Map<MediaSessionAction, MediaSessionActionHandler>();
  vi.stubGlobal(
    "MediaMetadata",
    class {
      constructor(init: MediaMetadataInit) {
        Object.assign(this, init);
      }
    },
  );
  const session = {
    metadata: null as MediaMetadata | null,
    playbackState: "none" as MediaSessionPlaybackState,
    setActionHandler(
      action: MediaSessionAction,
      handler: MediaSessionActionHandler | null,
    ) {
      if (handler) handlers.set(action, handler);
      else handlers.delete(action);
    },
  };
  Object.defineProperty(navigator, "mediaSession", {
    configurable: true,
    value: session,
  });
  return { session, handlers };
}

it("uses the library folder for pre-stamp artist and art", async () => {
  const { session } = mockMediaSession();
  const view = render(
    <PlayerView
      episode={{ ...episode, show: null }}
      onBack={() => {}}
      onSynthesis={() => {}}
    />,
  );
  const setMediaInfo = vi.fn();
  Object.assign(view.container.querySelector("audio")!, { setMediaInfo });
  await flush();
  expect(session.metadata?.artist).toBe("Show");
  expect(h.showPoster).toHaveBeenCalledWith("Show", "Show");
  expect(session.metadata?.artwork).toEqual([{ src: "/Show.jpg" }]);
  expect(setMediaInfo).toHaveBeenLastCalledWith(
    expect.objectContaining({ artist: "Show", artworkUrl: "/Show.jpg" }),
  );
});

it("keeps a stamped title and its poster on Now Playing", async () => {
  const { session } = mockMediaSession();
  render(
    <PlayerView
      episode={{ ...episode, showId: "test:show", show: "Letters" }}
      onBack={() => {}}
      onSynthesis={() => {}}
    />,
  );
  await flush();
  expect(h.showPoster).toHaveBeenCalledWith("test:show", "Letters");
  expect(session.metadata).toMatchObject({
    title: "Ep",
    artist: "Letters",
    artwork: [{ src: "/Letters.jpg" }],
  });
});

it.each([
  { name: "Review", props: { competingAudio: true } },
  { name: "Reading", props: { hideCompactControls: true } },
])("ignores queued actions after $name takes focus", async ({ props }) => {
  const { session, handlers } = mockMediaSession();
  const view = await mount();
  const queuedPlay = handlers.get("play")!;
  const queuedSeek = handlers.get("seekto")!;
  session.playbackState = "playing";
  view.rerender(
    <PlayerView
      episode={episode}
      {...props}
      onBack={() => {}}
      onSynthesis={() => {}}
    />,
  );
  act(() => {
    queuedPlay({ action: "play" });
    queuedSeek({ action: "seekto", seekTime: 6 });
  });
  expect(view.media.m.paused).toBe(true);
  expect(view.media.m.currentTime).toBe(0);
  expect(session.metadata).toBeNull();
  expect(session.playbackState).toBe("none");
});

it("keeps replacement metadata and ignores stale actions", async () => {
  const { session, handlers } = mockMediaSession();
  const view = await mount();
  const queuedPlay = handlers.get("play")!;
  const replacement = new MediaMetadata({ title: "Other" });
  const playReplacement = vi.fn();
  session.metadata = replacement;
  session.playbackState = "playing";
  session.setActionHandler("play", playReplacement);
  act(() => queuedPlay({ action: "play" }));
  expect(view.media.m.paused).toBe(true);
  view.unmount();
  expect(session.metadata).toBe(replacement);
  expect(session.playbackState).toBe("playing");
  expect(handlers.get("play")).toBe(playReplacement);
});

it("releases metadata and playback state on dismissal", async () => {
  const { session, handlers } = mockMediaSession();
  const view = await mount();
  session.playbackState = "playing";
  view.unmount();
  expect(session.metadata).toBeNull();
  expect(session.playbackState).toBe("none");
  expect(handlers.size).toBe(0);
});

async function mountPreview(source: LibraryEpisode["source"] = "drive") {
  h.state.lineCount = 12;
  const handoff = new PlaybackHandoff();
  const owner = document.createElement("audio");
  const ownerMedia = fakeMedia(owner);
  ownerMedia.m.paused = false;
  handoff.registerOwner(() => owner.pause());
  const props = {
    episode: { ...episode, source },
    onBack: () => {},
    onSynthesis: () => {},
    onPlayRequest: vi.fn(),
    handoff,
  };
  const view = render(<PlayerView {...props} preview />);
  const audio = view.container.querySelector("audio")!;
  const media = fakeMedia(audio);
  await flush();
  return { ...view, audio, media, ownerMedia, props };
}

it("resumes an untouched preview without seeking first", async () => {
  positions.save("cap-1", 750_000, 1_200_000, { localOnly: true });
  const { audio, media, props, rerender } = await mountPreview("daemon");
  play();
  expect(audio.play).toHaveBeenCalledOnce();
  act(() => media.metadata());
  await flush();
  expect(props.onPlayRequest).toHaveBeenCalledOnce();
  rerender(<PlayerView {...props} />);
  expect(audio.currentTime).toBe(750);
});

it("preserves the preview line position on local takeover", async () => {
  positions.save("cap-1", 51000, 1200000, { localOnly: true });
  const { audio, media, ownerMedia, props, rerender } =
    await mountPreview("daemon");
  const seek = screen.getByRole("slider", { name: "Seek" }) as HTMLInputElement;
  expect(seek.value).toBe("51000");
  expect(audio.hasAttribute("src")).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "Next line" }));
  expect(seek.value).toBe("61000");
  fireEvent.click(screen.getByRole("button", { name: "Previous line" }));
  expect(seek.value).toBe("51000");

  play();
  expect(audio.play).toHaveBeenCalledOnce();
  act(() => media.metadata());
  await flush();
  expect(props.onPlayRequest).toHaveBeenCalledOnce();
  expect(ownerMedia.m.paused).toBe(true);
  rerender(<PlayerView {...props} />);
  expect(audio.currentTime).toBe(51);
  expect(screen.getByRole("button", { name: "Pause" })).toBeTruthy();
});

it("waits for a fresh gesture after Drive audio becomes ready", async () => {
  const { audio, ownerMedia, props } = await mountPreview();
  play();
  await flush();
  expect(screen.getByText("Audio is ready. Tap Play to listen.")).toBeTruthy();
  expect(audio.play).not.toHaveBeenCalled();
  expect(ownerMedia.m.paused).toBe(false);

  vi.mocked(audio.play).mockRejectedValueOnce(
    new DOMException("Gesture required", "NotAllowedError"),
  );
  play();
  await flush();
  expect(screen.getByText("Tap Play to start this episode.")).toBeTruthy();
  expect(screen.getByText("hola")).toBeTruthy();
  expect(ownerMedia.m.paused).toBe(false);
  expect(props.onPlayRequest).not.toHaveBeenCalled();

  play();
  expect(audio.play).toHaveBeenCalledTimes(2);
  await flush();
  expect(props.onPlayRequest).toHaveBeenCalledOnce();
  expect(ownerMedia.m.paused).toBe(true);
});

it("keeps the transcript after the lock screen interrupts Play", async () => {
  const { handlers } = mockMediaSession();
  const { media } = await mount();
  act(() => media.metadata());
  const audio = h.state.audio!;
  vi.mocked(audio.play).mockRejectedValueOnce(
    new DOMException("Interrupted", "AbortError"),
  );
  act(() => {
    handlers.get("play")!({ action: "play" });
    handlers.get("pause")!({ action: "pause" });
  });
  await flush();
  expect(audio.pause).toHaveBeenCalled();
  expect(screen.getByText("hola")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Play" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Retry audio" })).toBeNull();
});
