import { describe, it, expect, vi, afterEach } from "vitest";
import { ReadingPlayer } from "./readingPlayer";
class AudioStub extends EventTarget {
  currentTime = 0;
  duration = 20;
  playbackRate = 1;
  preservesPitch = false;
  paused = true;
  ended = false;
  async play() {
    this.paused = false;
    this.dispatchEvent(new Event("play"));
    this.dispatchEvent(new Event("playing"));
  }
  pause() {
    this.paused = true;
    this.dispatchEvent(new Event("pause"));
  }
}
const sentences = [
  { text: "A", startMs: 1000, endMs: 3000 },
  { text: "B", startMs: 4000, endMs: 7000 },
];
afterEach(() => vi.useRealTimers());
describe("reading audio", () => {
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
      p.setSleep(5);
      vi.setSystemTime(Date.now() + 6 * 60_000);
      p.tick();
      expect(audio.paused).toBe(true);
      expect(p.snapshot().sleepUntil).toBeNull();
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

it("keeps the last displayed passage through silence with no active cue", async () => {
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

it("does not play the beginning for a clip beyond a short local file", async () => {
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

it("finishes intensive listening without rewinding into an unreachable cue", async () => {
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

it("continues the audio tail after studying the last overlapping cue", async () => {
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
