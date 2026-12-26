import { describe, it, expect, vi, afterEach } from "vitest";
import { ReadingPlayer } from "./readingPlayer";
class AudioStub extends EventTarget {
  currentTime = 0;
  duration = 20;
  playbackRate = 1;
  preservesPitch = false;
  paused = true;
  ended = false;
  pauseCalls = 0;
  async play() {
    this.paused = false;
    this.dispatchEvent(new Event("play"));
    this.dispatchEvent(new Event("playing"));
  }
  pause() {
    this.pauseCalls++;
    this.paused = true;
    this.dispatchEvent(new Event("pause"));
  }
}
const sentences = [
  { text: "A", startMs: 1000, endMs: 3000 },
  { text: "B", startMs: 4000, endMs: 7000 },
];
afterEach(() => vi.useRealTimers());
describe("resume before audio metadata", () => {
  function setup(src = "https://example.test/episode.wav") {
    const audio = Object.assign(new AudioStub(), { src, readyState: 0 });
    const player = new ReadingPlayer(
      audio as unknown as HTMLAudioElement,
      sentences,
    );
    const ready = vi.fn();
    const metadata = () => {
      audio.readyState = 1;
      audio.dispatchEvent(new Event("loadedmetadata"));
    };
    return { audio, player, ready, metadata };
  }

  it("starts at the saved position without seeking twice", async () => {
    const { audio, player, ready, metadata } = setup();
    try {
      player.resumeAt(5000, ready);
      expect(audio.currentTime).toBe(5);
      expect(ready).not.toHaveBeenCalled();
      await player.play();
      audio.currentTime = 5.012;
      metadata();
      expect(ready).toHaveBeenCalledOnce();
      expect(audio.currentTime).toBe(5.012);
      expect(player.snapshot()).toMatchObject({ timeMs: 5012, active: 1 });
      audio.currentTime = 8;
      metadata();
      expect(audio.currentTime).toBe(8);
      expect(ready).toHaveBeenCalledOnce();
    } finally {
      player.dispose();
    }
  });

  it.each([0, 5000, 10000])(
    "keeps a playing stream ahead of %i ms when metadata arrives late",
    async (start) => {
      const { audio, player, ready, metadata } = setup();
      try {
        player.resumeAt(start, ready);
        await player.play();
        audio.currentTime = start / 1000 + 0.5;
        metadata();
        expect(audio.currentTime).toBe(start / 1000 + 0.5);
        expect(player.snapshot().timeMs).toBe(start + 500);
        expect(ready).toHaveBeenCalledOnce();
      } finally {
        player.dispose();
      }
    },
  );

  it("seeks a previously loaded stream back to its saved point", () => {
    const { audio, player, ready, metadata } = setup();
    try {
      metadata();
      audio.currentTime = 8;
      audio.paused = false;
      player.resumeAt(5000, ready);
      expect(audio.currentTime).toBe(5);
      expect(ready).toHaveBeenCalledOnce();
    } finally {
      player.dispose();
    }
  });

  it("does not rewind the first samples on a fresh stream", () => {
    const { audio, player, ready, metadata } = setup();
    try {
      player.resumeAt(0, ready);
      audio.currentTime = 0.003;
      metadata();
      expect(audio.currentTime).toBe(0.003);
      expect(ready).toHaveBeenCalledOnce();
    } finally {
      player.dispose();
    }
  });

  it("resumes past the last subtitle when metadata is already ready", () => {
    const { audio, player, ready } = setup();
    try {
      audio.readyState = 1;
      player.resumeAt(16200, ready);
      expect(ready).toHaveBeenCalledOnce();
      expect(audio.currentTime).toBe(16.2);
      expect(player.snapshot()).toMatchObject({
        timeMs: 16200,
        durationMs: 20000,
      });
    } finally {
      player.dispose();
    }
  });

  it("uses the current audio duration even between ticks", () => {
    const { audio, player } = setup();
    try {
      audio.duration = Number.NaN;
      player.seek(17000);
      expect(audio.currentTime).toBe(7);
      audio.duration = 19;
      player.seek(17000);
      expect(audio.currentTime).toBe(17);
      audio.duration = 15;
      player.seek(17000);
      expect(audio.currentTime).toBe(15);
    } finally {
      player.dispose();
    }
  });

  it("recovers a default start lost while loading", () => {
    const { audio, player, ready, metadata } = setup();
    try {
      player.resumeAt(5000, ready);
      audio.currentTime = 0;
      metadata();
      expect(audio.currentTime).toBe(5);
      expect(ready).toHaveBeenCalledOnce();
    } finally {
      player.dispose();
    }
  });

  it("keeps an explicit clip past the last cue while duration is zero", async () => {
    const { audio, player, metadata } = setup();
    try {
      audio.duration = 0;
      player.seek(17000);
      expect(audio.currentTime).toBe(7);
      await player.clip(8000, 9500);
      audio.duration = 12;
      metadata();
      expect(audio.currentTime).toBe(8);
      expect(player.snapshot().durationMs).toBe(12000);
      audio.currentTime = 9.5;
      player.tick();
      expect(audio.paused).toBe(true);
    } finally {
      player.dispose();
    }
  });

  it("keeps progress after an early passage tap", async () => {
    const { audio, player, ready, metadata } = setup();
    try {
      player.resumeAt(5000, ready);
      await player.playFromSentence(1);
      audio.currentTime = 4.4;
      metadata();
      expect(audio.currentTime).toBe(4.4);
      expect(player.snapshot().timeMs).toBe(4400);
    } finally {
      player.dispose();
    }
  });

  it("honors the last passage chosen during a slow resume", async () => {
    const { audio, player, ready, metadata } = setup();
    try {
      player.resumeAt(5000, ready);
      player.seek(2000);
      await player.playFromSentence(1);
      audio.currentTime = 0; // The stream lost its default start.
      metadata();
      expect(ready).toHaveBeenCalledOnce();
      expect(audio.currentTime).toBe(4);
      expect(player.snapshot()).toMatchObject({ timeMs: 4000, playing: true });
    } finally {
      player.dispose();
    }
  });

  it("keeps an early replay's speed and stop point on load", async () => {
    const { audio, player, metadata } = setup("blob:offline");
    try {
      player.resumeAt(5000, vi.fn());
      await player.clip(1000, 3000, true);
      metadata();
      expect(audio.currentTime).toBe(1);
      expect(audio.playbackRate).toBe(0.5);
      audio.currentTime = 3.01;
      audio.dispatchEvent(new Event("timeupdate"));
      expect(audio.paused).toBe(true);
      expect(audio.playbackRate).toBe(1);
      expect(audio.currentTime).toBe(3);
    } finally {
      player.dispose();
    }
  });

  it("leaves an unloaded blob alone and discards a late callback", () => {
    const { audio, player, ready, metadata } = setup("blob:offline");
    player.resumeAt(20000, ready);
    expect(audio.currentTime).toBe(0);
    player.dispose();
    metadata();
    expect(ready).not.toHaveBeenCalled();
    expect(audio.currentTime).toBe(0);
  });

  function rejectingSetup() {
    const { audio, player, ready, metadata } = setup();
    let seconds = 0;
    Object.defineProperty(audio, "currentTime", {
      get: () => seconds,
      set: (value: number) => {
        if (!audio.readyState) throw Error("Metadata required");
        seconds = value;
      },
    });
    return { audio, player, ready, metadata };
  }

  it("waits for metadata when the browser rejects an early seek", () => {
    const { audio, player, ready, metadata } = rejectingSetup();
    try {
      player.resumeAt(5000, ready);
      expect(ready).not.toHaveBeenCalled();
      metadata();
      expect(audio.currentTime).toBe(5);
      expect(ready).toHaveBeenCalledOnce();
    } finally {
      player.dispose();
    }
  });

  it("defers a rejected passage seek and keeps sentence mode", async () => {
    const { audio, player, ready, metadata } = rejectingSetup();
    try {
      player.setIntensive(true);
      player.resumeAt(1200, ready);
      await player.playFromSentence(1);
      metadata();
      expect(ready).toHaveBeenCalledOnce();
      expect(audio.currentTime).toBe(4);
      expect(audio.paused).toBe(false);
      audio.currentTime = 4.1;
      audio.dispatchEvent(new Event("timeupdate"));
      expect(audio.paused).toBe(false);
      audio.currentTime = 7.02;
      audio.dispatchEvent(new Event("timeupdate"));
      expect(audio.paused).toBe(true);
      expect(audio.currentTime).toBe(7);
    } finally {
      player.dispose();
    }
  });

  it("keeps native seeks behind metadata", () => {
    const { audio, player, ready, metadata } = setup();
    Object.assign(audio, { setPlaybackBoundary: vi.fn() });
    try {
      player.resumeAt(5000, ready);
      expect(audio.currentTime).toBe(0);
      metadata();
      expect(audio.currentTime).toBe(5);
      expect(ready).toHaveBeenCalledOnce();
    } finally {
      player.dispose();
    }
  });
});
describe("local audiobook end", () => {
  it("rewinds from the end without requesting a byte past EOF", async () => {
    const audio = Object.assign(new AudioStub(), {
      src: "blob:reading-test",
      duration: 12,
    });
    let seconds = 0;
    Object.defineProperty(audio, "currentTime", {
      get: () => seconds,
      set: (value: number) => {
        if (value >= audio.duration) throw Error("Invalid blob byte range");
        seconds = value;
      },
    });
    const ended = vi.fn();
    const p = new ReadingPlayer(
      audio as unknown as HTMLAudioElement,
      sentences,
      undefined,
      0,
      ended,
    );
    try {
      p.tick();
      await p.play();
      p.seek(12000);
      p.tick();
      expect(p.snapshot()).toMatchObject({ timeMs: 12000, playing: false });
      expect(audio.paused).toBe(true);
      p.seek(p.snapshot().timeMs - 10000);
      await p.play();
      expect(audio.currentTime).toBe(2);
      p.seek(15000);
      await p.replay();
      expect(audio.currentTime).toBe(4);
      p.seek(12000);
      await p.play();
      expect(p.snapshot()).toMatchObject({ timeMs: 0, playing: true });
      expect(ended).not.toHaveBeenCalled();
    } finally {
      p.dispose();
    }
  });

  it("still forwards an exact-end seek to native playback", () => {
    const audio = Object.assign(new AudioStub(), {
      src: "blob:reading-test",
      setPlaybackBoundary: vi.fn(),
    });
    const p = new ReadingPlayer(
      audio as unknown as HTMLAudioElement,
      sentences,
    );
    try {
      p.seek(20000);
      expect(audio.currentTime).toBe(20);
    } finally {
      p.dispose();
    }
  });
});
describe("reading audio", () => {
  it.each([0, Number.NaN, Number.POSITIVE_INFINITY])(
    "keeps the known transcript duration when native duration is %s",
    (nativeDuration) => {
      const audio = new AudioStub();
      audio.duration = nativeDuration;
      const p = new ReadingPlayer(
        audio as unknown as HTMLAudioElement,
        sentences,
      );

      p.tick();

      expect(p.snapshot().durationMs).toBe(7000);
      p.dispose();
    },
  );

  it(
    "replays the current sentence, restores slow replay speed, and honors " +
      "silence",
    async () => {
      const audio = new AudioStub(),
        p = new ReadingPlayer(audio as unknown as HTMLAudioElement, sentences);
      p.setRate(1.5);
      p.seek(5500);
      await p.replay(true);
      expect(audio.currentTime).toBe(4);
      expect(audio.playbackRate).toBe(0.75);
      audio.currentTime = 7.1;
      p.tick();
      expect(audio.paused).toBe(true);
      expect(audio.playbackRate).toBe(1.5);
      expect(p.snapshot().active).toBe(-1);
      p.dispose();
    },
  );
  it(
    "does not cancel a previous-sentence replay on a delayed native pause " +
      "update",
    async () => {
      const audio = new AudioStub(),
        boundaries: (number | null)[] = [],
        native = audio as unknown as HTMLAudioElement & {
          setPlaybackBoundary: (ms: number | null) => void;
        };
      native.setPlaybackBoundary = (ms) => boundaries.push(ms);
      // Capacitor resolves play() before its native `playing` state event
      // crosses back into the WebView.
      audio.play = async () => {};
      const p = new ReadingPlayer(native, sentences);
      p.seek(6500);

      await p.replay(false, true);
      expect(audio.currentTime).toBe(1);
      expect(boundaries.at(-1)).toBe(3000);

      // Native pause/seek events cross the Capacitor bridge separately. The
      // pause event can still report the pre-seek position after replay starts.
      audio.currentTime = 6.5;
      audio.paused = true;
      audio.dispatchEvent(new Event("pause"));

      expect(audio.pauseCalls).toBe(1);
      expect(boundaries.at(-1)).toBe(3000);

      audio.currentTime = 1;
      audio.paused = false;
      audio.dispatchEvent(new Event("playing"));
      audio.currentTime = 3.1;
      p.tick();
      expect(audio.pauseCalls).toBe(2);
      expect(boundaries.at(-1)).toBeNull();
      p.dispose();
    },
  );
  it(
    "keeps half-speed replay active through a delayed boundary-position " +
      "update",
    async () => {
      const audio = new AudioStub(),
        p = new ReadingPlayer(audio as unknown as HTMLAudioElement, sentences);
      audio.play = async () => {};
      p.setRate(1.5);
      p.seek(7000);

      await p.replay(true);
      expect(audio.currentTime).toBe(4);
      expect(audio.playbackRate).toBe(0.75);

      audio.currentTime = 7;
      audio.paused = true;
      audio.dispatchEvent(new Event("pause"));

      expect(audio.pauseCalls).toBe(1);
      expect(audio.playbackRate).toBe(0.75);

      audio.currentTime = 4;
      audio.paused = false;
      audio.dispatchEvent(new Event("playing"));
      audio.currentTime = 7;
      p.tick();
      expect(audio.pauseCalls).toBe(2);
      expect(audio.playbackRate).toBe(1.5);
      p.dispose();
    },
  );
  it(
    "pauses intensive listening at each sentence and continues at the next " +
      "real start",
    async () => {
      const audio = new AudioStub(),
        p = new ReadingPlayer(audio as unknown as HTMLAudioElement, sentences);
      p.setIntensive(true);
      await p.play();
      audio.currentTime = 3.1;
      p.tick();
      expect(audio.paused).toBe(true);
      expect(p.snapshot().waiting).toBe(true);
      await p.play();
      expect(audio.currentTime).toBe(4);
      audio.currentTime = 7.1;
      p.tick();
      expect(audio.paused).toBe(true);
      p.dispose();
    },
  );
  it(
    "starts a selected passage and continues unless sentence mode is " +
      "enabled",
    async () => {
      const audio = new AudioStub(),
        p = new ReadingPlayer(audio as unknown as HTMLAudioElement, sentences);
      await p.playFromSentence(0);
      expect(audio.currentTime).toBe(1);
      audio.currentTime = 3.1;
      p.tick();
      expect(audio.paused).toBe(false);
      p.setIntensive(true);
      await p.playFromSentence(1);
      audio.currentTime = 7.1;
      p.tick();
      expect(p.snapshot().waiting).toBe(true);
      expect(audio.paused).toBe(true);
      p.dispose();
    },
  );
  it(
    "does not cancel a selected sentence on a delayed native pre-seek " +
      "update",
    async () => {
      const audio = new AudioStub(),
        boundaries: (number | null)[] = [],
        native = audio as unknown as HTMLAudioElement & {
          setPlaybackBoundary: (ms: number | null) => void;
        };
      native.setPlaybackBoundary = (ms) => boundaries.push(ms);
      audio.play = async () => {};
      const p = new ReadingPlayer(native, sentences);
      p.seek(6500);
      p.setIntensive(true);

      await p.playFromSentence(0);
      audio.currentTime = 6.5;
      audio.paused = true;
      audio.dispatchEvent(new Event("pause"));

      expect(audio.pauseCalls).toBe(1);
      expect(boundaries.at(-1)).toBe(3000);
      p.dispose();
    },
  );
  it("clears a replay boundary when playback is rejected", async () => {
    const audio = new AudioStub(),
      boundaries: (number | null)[] = [],
      native = audio as unknown as HTMLAudioElement & {
        setPlaybackBoundary: (ms: number | null) => void;
      };
    native.setPlaybackBoundary = (ms) => boundaries.push(ms);
    audio.play = vi.fn().mockRejectedValueOnce(Error("interrupted"));
    const p = new ReadingPlayer(native, sentences);
    p.seek(5500);

    await expect(p.replay()).rejects.toThrow("interrupted");

    expect(boundaries.at(-1)).toBeNull();
    audio.play = AudioStub.prototype.play.bind(audio);
    await p.play();
    audio.currentTime = 7.1;
    p.tick();
    expect(audio.paused).toBe(false);
    p.dispose();
  });
  it(
    "notifies the reader only when the complete audio ends, not at a " +
      "sentence boundary",
    () => {
      const audio = new AudioStub(),
        ended = vi.fn();
      const p = new ReadingPlayer(
        audio as unknown as HTMLAudioElement,
        sentences,
        () => () => {},
        0,
        ended,
      );
      audio.ended = true;
      audio.dispatchEvent(new Event("ended"));
      expect(ended).toHaveBeenCalledTimes(1);
      audio.ended = false;
      p.setIntensive(true);
      void p.play();
      audio.currentTime = 3;
      audio.ended = true;
      audio.dispatchEvent(new Event("ended"));
      expect(ended).toHaveBeenCalledTimes(1);
      p.dispose();
    },
  );
  it(
    "expires sleep by wall clock after background suspension and clears " +
      "audio holds on disposal",
    async () => {
      vi.useFakeTimers();
      const audio = new AudioStub(),
        release = vi.fn(),
        hold = vi.fn(() => release),
        p = new ReadingPlayer(
          audio as unknown as HTMLAudioElement,
          sentences,
          hold,
        );
      await p.play();
      const sleep = vi.fn();
      Object.assign(audio, { setSleepDeadline: sleep });
      p.setSleep(5);
      vi.setSystemTime(Date.now() + 6 * 60_000);
      p.tick();
      expect(audio.paused).toBe(true);
      expect(p.snapshot().sleepUntil).toBeNull();
      expect(sleep).toHaveBeenLastCalledWith(null);
      expect(release).toHaveBeenCalledTimes(1);
      await p.play();
      p.dispose();
      expect(audio.paused).toBe(true);
      expect(release).toHaveBeenCalledTimes(2);
      expect(vi.getTimerCount()).toBe(0);
    },
  );
  it("does not leave a playing state after autoplay rejection", async () => {
    const audio = new AudioStub();
    audio.play = async () => {
      throw Error("gesture required");
    };
    const p = new ReadingPlayer(
      audio as unknown as HTMLAudioElement,
      sentences,
    );
    await expect(p.play()).rejects.toThrow("gesture required");
    expect(p.snapshot().playing).toBe(false);
    p.dispose();
  });
});
it(
  "honors a native boundary stop even when the webview observes it after " +
    "audio already paused",
  async () => {
    const audio = new AudioStub(),
      boundaries: (number | null)[] = [],
      sleep: (number | null)[] = [];
    const native = audio as unknown as HTMLAudioElement & {
      setPlaybackBoundary: (ms: number | null) => void;
      setSleepDeadline: (ms: number | null) => void;
    };
    native.setPlaybackBoundary = (ms) => boundaries.push(ms);
    native.setSleepDeadline = (ms) => sleep.push(ms);
    const p = new ReadingPlayer(native, sentences);
    p.setIntensive(true);
    await p.play();
    expect(boundaries.at(-1)).toBe(3000);
    p.setSleep(5);
    expect(sleep.at(-1)).toBeGreaterThan(Date.now());
    audio.currentTime = 3;
    audio.paused = true;
    audio.ended = true;
    audio.dispatchEvent(new Event("ended"));
    expect(p.snapshot().waiting).toBe(true);
    expect(p.snapshot().playing).toBe(false);
    p.dispose();
    expect(boundaries.at(-1)).toBeNull();
    expect(sleep.at(-1)).toBeNull();
  },
);

it(
  "keeps intensive study and replay on the sentence just heard at an " +
    "adjacent boundary",
  async () => {
    const audio = new AudioStub();
    const p = new ReadingPlayer(audio as unknown as HTMLAudioElement, [
      { text: "First", startMs: 0, endMs: 1000 },
      { text: "Second", startMs: 1000, endMs: 2000 },
    ]);
    p.setIntensive(true);
    await p.play();
    audio.currentTime = 1.04;
    p.tick();
    expect(p.snapshot()).toMatchObject({
      active: 0,
      waiting: true,
      timeMs: 1000,
    });
    await p.replay();
    expect(audio.currentTime).toBe(0);
    audio.currentTime = 1.02;
    p.tick();
    await p.play();
    expect(audio.currentTime).toBe(1);
    audio.currentTime = 2.02;
    p.tick();
    expect(p.snapshot()).toMatchObject({ active: 1, waiting: true });
    p.dispose();
  },
);

it("continues untimed audio after the final aligned sentence", async () => {
  const audio = new AudioStub();
  const p = new ReadingPlayer(audio as unknown as HTMLAudioElement, [
    { text: "A", startMs: 0, endMs: 1000 },
  ]);
  p.setIntensive(true);
  await p.play();
  audio.currentTime = 1.05;
  p.tick();
  expect(audio.paused).toBe(true);
  await p.play();
  expect(audio.paused).toBe(false);
  expect(audio.currentTime).toBe(1);
  p.dispose();
});
it(
  "finishes intensive listening at the end of the file without restarting " +
    "audio",
  async () => {
    const audio = new AudioStub();
    audio.duration = 1;
    const p = new ReadingPlayer(audio as unknown as HTMLAudioElement, [
      { text: "A", startMs: 0, endMs: 1000 },
    ]);
    p.setIntensive(true);
    await p.play();
    audio.currentTime = 1;
    p.tick();
    await p.play();
    expect(audio.paused).toBe(true);
    expect(p.snapshot().waiting).toBe(false);
    p.dispose();
  },
);

describe("local audiobook end", () => {
  function localAudio() {
    const audio = Object.assign(new AudioStub(), {
      src: "blob:reading-test",
      duration: 12,
      readyState: 1,
    });
    let seconds = 0;
    // WebKit requests bytes starting past the last byte on an exact-end seek.
    Object.defineProperty(audio, "currentTime", {
      get: () => seconds,
      set: (value: number) => {
        if (value >= audio.duration) throw Error("Invalid blob byte range");
        seconds = value;
      },
    });
    return audio;
  }

  it("rewinds ten seconds from the end without reading past it", async () => {
    const audio = localAudio();
    const p = new ReadingPlayer(
      audio as unknown as HTMLAudioElement,
      sentences,
    );
    try {
      p.tick();
      await p.play();
      p.seek(12000);
      p.tick();
      expect(p.snapshot()).toMatchObject({ timeMs: 12000, playing: false });
      expect(audio.paused).toBe(true);
      p.seek(p.snapshot().timeMs - 10000);
      await p.play();
      expect(audio.currentTime).toBe(2);
      expect(p.snapshot()).toMatchObject({ timeMs: 2000, playing: true });
    } finally {
      p.dispose();
    }
  });

  it("restores a completed book and restarts on explicit play", async () => {
    const audio = localAudio();
    audio.readyState = 0;
    const p = new ReadingPlayer(
      audio as unknown as HTMLAudioElement,
      sentences,
      undefined,
      12000,
    );
    try {
      audio.readyState = 1;
      p.tick();
      expect(p.snapshot().timeMs).toBe(12000);
      await p.play();
      expect(p.snapshot()).toMatchObject({ timeMs: 0, playing: true });
    } finally {
      p.dispose();
    }
  });

  it("seeks before metadata and replays the last passage", async () => {
    const audio = localAudio();
    audio.readyState = 0;
    const p = new ReadingPlayer(
      audio as unknown as HTMLAudioElement,
      sentences,
    );
    try {
      p.seek(15000);
      audio.readyState = 1;
      p.tick();
      expect(p.snapshot().timeMs).toBe(12000);
      await p.replay();
      expect(audio.currentTime).toBe(4);
      expect(p.snapshot().playing).toBe(true);
    } finally {
      p.dispose();
    }
  });
});

it("keeps saved progress through early ticks and metadata delivery", () => {
  const audio = Object.assign(new AudioStub(), { readyState: 0 });
  const player = new ReadingPlayer(
    audio as unknown as HTMLAudioElement,
    sentences,
    undefined,
    4500,
  );
  const positions: number[] = [];
  player.subscribe(() => positions.push(player.snapshot().timeMs));
  player.tick();
  expect(player.snapshot().timeMs).toBe(4500);
  audio.readyState = 1;
  audio.dispatchEvent(new Event("loadedmetadata"));
  expect(audio.currentTime).toBe(4.5);
  expect(positions).not.toContain(0);
  player.seek(0);
  audio.dispatchEvent(new Event("loadedmetadata"));
  expect(audio.currentTime).toBe(0);
  player.dispose();
});

it.each([
  { slow: false, previous: false },
  { slow: true, previous: false },
  { slow: false, previous: true },
])("targets saved time before metadata %o", async ({ slow, previous }) => {
  const audio = Object.assign(new AudioStub(), {
    readyState: 0,
    setPlaybackBoundary: vi.fn(),
  });
  const player = new ReadingPlayer(
    audio as unknown as HTMLAudioElement,
    sentences,
    undefined,
    4500,
  );
  await player.replay(slow, previous);
  audio.currentTime = 0;
  audio.readyState = 1;
  audio.dispatchEvent(new Event("loadedmetadata"));
  expect(audio.currentTime).toBe(previous ? 1 : 4);
  expect(audio.playbackRate).toBe(slow ? 0.5 : 1);
  expect(audio.setPlaybackBoundary).toHaveBeenLastCalledWith(
    previous ? 3000 : 7000,
  );
  player.dispose();
});

it("keeps the displayed passage through silence without a cue", async () => {
  const audio = new AudioStub();
  const player = new ReadingPlayer(
    audio as unknown as HTMLAudioElement,
    sentences,
  );
  try {
    await player.play();
    audio.currentTime = 2;
    player.tick();
    expect(player.snapshot()).toMatchObject({ active: 0, displayActive: 0 });
    audio.currentTime = 3.5;
    player.tick();
    expect(player.snapshot()).toMatchObject({ active: -1, displayActive: 0 });
    audio.currentTime = 4.1;
    player.tick();
    expect(player.snapshot()).toMatchObject({ active: 1, displayActive: 1 });
  } finally {
    player.dispose();
  }
});

it("avoids playing the start for a clip beyond a short file", async () => {
  const audio = Object.assign(new AudioStub(), {
    src: "blob:short",
    duration: 5,
    readyState: 1,
  });
  const play = vi.spyOn(audio, "play");
  const player = new ReadingPlayer(
    audio as unknown as HTMLAudioElement,
    sentences,
  );
  try {
    await expect(player.clip(8000, 9000)).rejects.toThrow(
      "outside this audiobook",
    );
    expect(() => player.seekToAudio(8000)).toThrow("outside this audiobook");
    expect(play).not.toHaveBeenCalled();
    await player.clip(2000, 3000);
    expect(audio.currentTime).toBe(2);
    audio.currentTime = 3.1;
    player.tick();
    expect(audio.paused).toBe(true);
    expect(audio.currentTime).toBe(3);
  } finally {
    player.dispose();
  }
});

it("finishes intensive listening past an unreachable cue", async () => {
  const audio = Object.assign(new AudioStub(), {
    src: "blob:short",
    duration: 5,
    readyState: 1,
  });
  const player = new ReadingPlayer(audio as unknown as HTMLAudioElement, [
    { text: "First", startMs: 1000, endMs: 5000 },
    { text: "Beyond EOF", startMs: 8000, endMs: 9000 },
  ]);
  try {
    player.setIntensive(true);
    await player.play();
    audio.currentTime = 5;
    player.tick();
    expect(player.snapshot()).toMatchObject({ waiting: true, timeMs: 5000 });
    await player.play();
    expect(player.snapshot()).toMatchObject({
      waiting: false,
      timeMs: 5000,
      playing: false,
    });
    await player.play();
    expect(player.snapshot()).toMatchObject({ timeMs: 0, playing: true });
  } finally {
    player.dispose();
  }
});

it.each([2, 8])(
  "rechecks a clip requested before metadata at %ss",
  async (start) => {
    const audio = Object.assign(new AudioStub(), {
      src: "blob:metadata",
      duration: NaN,
      readyState: 0,
    });
    const player = new ReadingPlayer(
      audio as unknown as HTMLAudioElement,
      sentences,
    );
    try {
      await player.clip(start * 1000, (start + 1) * 1000);
      audio.duration = 5;
      audio.readyState = 1;
      audio.dispatchEvent(new Event("loadedmetadata"));
      if (start < audio.duration) {
        expect(audio.currentTime).toBe(start);
        expect(player.snapshot().playing).toBe(true);
      } else {
        expect(audio.paused).toBe(true);
        expect(player.snapshot().error).toContain("outside this audiobook");
      }
    } finally {
      player.dispose();
    }
  },
);

it("plays the audio tail after studying the last overlapping cue", async () => {
  const audio = new AudioStub();
  const player = new ReadingPlayer(audio as unknown as HTMLAudioElement, [
    { text: "Long cue", startMs: 0, endMs: 10000 },
    { text: "Nested cue", startMs: 2000, endMs: 4000 },
  ]);
  try {
    player.setIntensive(true);
    await player.play();
    audio.currentTime = 10;
    player.tick();
    expect(player.snapshot().active).toBe(0);
    await player.play();
    audio.currentTime = 4;
    player.tick();
    expect(player.snapshot()).toMatchObject({ active: 1, waiting: true });
    await player.play();
    audio.currentTime = 10.1;
    player.tick();
    expect(player.snapshot()).toMatchObject({ playing: true, waiting: false });
  } finally {
    player.dispose();
  }
});

it.each([true, false])(
  "does not advance an episode after native timeupdate consumes a sentence " +
    "boundary (intensive=%s)",
  async (intensive) => {
    const audio = new AudioStub(),
      finished = vi.fn();
    const p = new ReadingPlayer(
      audio as unknown as HTMLAudioElement,
      sentences,
      undefined,
      0,
      finished,
    );
    p.setIntensive(intensive);
    if (intensive) await p.play();
    else await p.clip(1000, 3000);
    audio.currentTime = 3;
    audio.paused = true;
    audio.ended = true;
    audio.dispatchEvent(new Event("timeupdate"));
    audio.dispatchEvent(new Event("ended"));
    // A later bridge snapshot may repeat ended after a seek response.
    audio.ended = true;
    audio.dispatchEvent(new Event("ended"));
    expect(finished).not.toHaveBeenCalled();
    p.setIntensive(false);
    p.seek(4000);
    await p.play();
    audio.currentTime = audio.duration;
    audio.ended = true;
    audio.dispatchEvent(new Event("timeupdate"));
    audio.dispatchEvent(new Event("ended"));
    expect(finished).toHaveBeenCalledTimes(1);
    p.dispose();
  },
);
