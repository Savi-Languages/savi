import { describe, it, expect, vi, afterEach } from "vitest";
import { captionDialoguePositions } from "./captionDialogue";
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
it("rewinds from the decoder between timeupdate events", () => {
  const audio = new AudioStub();
  const player = new ReadingPlayer(audio as unknown as HTMLAudioElement, []);
  try {
    audio.currentTime = 13.5;
    expect(player.snapshot().timeMs).toBe(0);
    player.seekBy(-10000);
    expect(audio.currentTime).toBe(3.5);
    player.seekBy(-10000);
    expect(audio.currentTime).toBe(0);
  } finally {
    player.dispose();
  }
});
it("studies the last cue when audio ends between milliseconds", async () => {
  const audio = new AudioStub();
  audio.duration = 3.71575;
  const player = new ReadingPlayer(audio as unknown as HTMLAudioElement, [
    { text: "Last sentence", startMs: 0, endMs: 3716 },
  ]);
  try {
    player.setIntensive(true);
    await player.play();
    audio.currentTime = audio.duration;
    audio.paused = audio.ended = true;
    audio.dispatchEvent(new Event("ended"));
    expect(player.snapshot()).toMatchObject({ active: 0, waiting: true });
    expect(audio.currentTime).toBe(audio.duration);
    await player.play();
    expect(player.snapshot().waiting).toBe(false);
    expect(audio.paused).toBe(true);
  } finally {
    player.dispose();
  }
});
it("studies dialogue through sound-only episode cues", async () => {
  const audio = new AudioStub();
  const lines = [
    { text: "♪〜", startMs: 0, endMs: 800 },
    { text: "行こう", startMs: 1000, endMs: 2400 },
    { text: "（エンジン音）", startMs: 2000, endMs: 3000 },
    { text: "読める字幕" },
    { text: "待って", startMs: 4000, endMs: 5000 },
  ];
  const player = new ReadingPlayer(
    audio as unknown as HTMLAudioElement,
    lines,
    undefined,
    undefined,
    captionDialoguePositions(lines, "ja"),
  );
  try {
    expect(player.recentPassage(500)).toBe(-1);
    expect(player.recentPassage(2300)).toBe(1);
    expect(player.recentPassage(3700)).toBe(1);
    expect(player.recentPassage(4100)).toBe(4);
    player.setIntensive(true);
    await player.play();
    audio.currentTime = 0.9;
    player.tick();
    expect(player.snapshot().playing).toBe(true);
    audio.currentTime = 2.4;
    player.tick();
    expect(player.snapshot()).toMatchObject({ active: 1, waiting: true });
    await player.play();
    expect(audio.currentTime).toBe(4);
    player.seek(2800);
    await player.replay();
    expect(audio.currentTime).toBe(1);
    player.seek(4200);
    await player.replay(false, true);
    expect(audio.currentTime).toBe(1);
  } finally {
    player.dispose();
  }
});

describe("reading audio", () => {
  it("settles a clip if WebKit lands late after pausing", async () => {
    const audio = new AudioStub();
    const player = new ReadingPlayer(
      audio as unknown as HTMLAudioElement,
      sentences,
    );
    try {
      await player.clip(1000, 1500);
      audio.currentTime = 1.6;
      player.tick();
      expect(audio.paused).toBe(true);
      expect(audio.currentTime).toBe(1.5);
      // The setter reports success before the decoder finishes seeking.
      audio.currentTime = 1.86;
      audio.dispatchEvent(new Event("seeked"));
      expect(player.snapshot().timeMs).toBe(1500);
      // A manual seek supersedes the previous clip's landing position.
      player.seek(5000);
      audio.dispatchEvent(new Event("seeked"));
      expect(audio.currentTime).toBe(5);
    } finally {
      player.dispose();
    }
  });

  it("publishes the restored time at a passage boundary", async () => {
    const audio = Object.assign(new AudioStub(), { readyState: 4 });
    const player = new ReadingPlayer(
      audio as unknown as HTMLAudioElement,
      sentences,
    );
    try {
      player.setIntensive(true);
      await player.play();
      audio.currentTime = 3;
      player.tick();
      expect(player.snapshot().waiting).toBe(true);
      const resumed: number[] = [];
      player.subscribe(() => {
        const state = player.snapshot();
        if (player.positionRestored && !state.waiting)
          resumed.push(state.timeMs);
      });
      player.restorePosition(5500);
      expect(new Set(resumed)).toEqual(new Set([5500]));
    } finally {
      player.dispose();
    }
  });
  it("keeps the saved time until that range becomes seekable", () => {
    let end = 1;
    const audio = Object.assign(new AudioStub(), {
      readyState: 1,
      seekable: { length: 1, start: () => 0, end: () => end },
    });
    const player = new ReadingPlayer(
      audio as unknown as HTMLAudioElement,
      sentences,
    );
    try {
      player.restorePosition(5000);
      expect(player.positionRestored).toBe(false);
      expect(audio.currentTime).toBe(0);
      end = 8;
      audio.dispatchEvent(new Event("progress"));
      expect(player.positionRestored).toBe(true);
      expect(player.snapshot().timeMs).toBe(5000);
      player.restorePosition(15_000);
      expect(player.positionRestored).toBe(false);
      player.seek(2000);
      end = 18;
      audio.dispatchEvent(new Event("canplay"));
      expect(player.snapshot().timeMs).toBe(2000);
    } finally {
      player.dispose();
    }
  });
  it("keeps the resume target through an optimistic browser seek", () => {
    const audio = Object.assign(new AudioStub(), {
      readyState: 4,
      seeking: false,
    });
    const attempts: number[] = [];
    let clock = 0;
    Object.defineProperty(audio, "currentTime", {
      get: () => clock,
      set: (target: number) => {
        clock = target;
        audio.seeking = true;
        attempts.push(target);
      },
    });
    const player = new ReadingPlayer(
      audio as unknown as HTMLAudioElement,
      sentences,
    );
    try {
      player.restorePosition(5000);
      audio.dispatchEvent(new Event("canplay"));
      expect(player.positionRestored).toBe(false);
      expect(attempts).toEqual([5]);
      clock = 0.01;
      audio.seeking = false;
      audio.dispatchEvent(new Event("seeked"));
      expect(attempts).toEqual([5, 5]);
      expect(player.positionRestored).toBe(false);
      clock = 5.013;
      audio.seeking = false;
      audio.dispatchEvent(new Event("seeked"));
      expect(player.positionRestored).toBe(true);
      expect(player.snapshot().timeMs).toBe(5013);
    } finally {
      player.dispose();
    }
  });

  it("accepts a resume that advanced before the seek event arrived", () => {
    vi.useFakeTimers();
    const audio = Object.assign(new AudioStub(), {
      readyState: 4,
      seeking: false,
      paused: false,
    });
    let time = 0;
    const seeks: number[] = [];
    Object.defineProperty(audio, "currentTime", {
      get: () => time,
      set: (value) => {
        seeks.push(value);
        audio.seeking = true;
      },
    });
    const player = new ReadingPlayer(
      audio as unknown as HTMLAudioElement,
      sentences,
    );
    try {
      player.restorePosition(5000);
      vi.advanceTimersByTime(400);
      audio.seeking = false;
      time = 5.36;
      audio.dispatchEvent(new Event("seeked"));
      expect(player.positionRestored).toBe(true);
      expect(seeks).toEqual([5]);
      expect(player.snapshot().timeMs).toBe(5360);
    } finally {
      player.dispose();
    }
  });

  it(
    "bounds rejected resume seeks and " +
      "lets the listener choose a new " +
      "time",
    () => {
      const audio = Object.assign(new AudioStub(), { readyState: 4 });
      const attempts: number[] = [];
      let clock = 0;
      Object.defineProperty(audio, "currentTime", {
        get: () => clock,
        set: (target: number) => {
          attempts.push(target);
          if (target < 3) clock = target;
        },
      });
      const player = new ReadingPlayer(
        audio as unknown as HTMLAudioElement,
        sentences,
      );
      try {
        player.restorePosition(5000);
        for (let i = 0; i < 10; i++)
          audio.dispatchEvent(new Event("timeupdate"));
        expect(attempts).toEqual([5, 5, 5]);
        expect(player.positionRestored).toBe(false);
        expect(player.snapshot().error).toContain("choose a time");
        player.seek(2000);
        expect(player.positionRestored).toBe(true);
        expect(player.snapshot().timeMs).toBe(2000);
        expect(player.snapshot().error).toBe("");
      } finally {
        player.dispose();
      }
    },
  );

  it("clamps an old bookmark once a shorter replacement has loaded", () => {
    const audio = Object.assign(new AudioStub(), {
      readyState: 4,
      duration: 0,
      seekable: { length: 1, start: () => 0, end: () => 3 },
      buffered: { length: 1, start: () => 0, end: () => 3 },
    });
    const player = new ReadingPlayer(
      audio as unknown as HTMLAudioElement,
      sentences,
    );
    try {
      player.restorePosition(5000);
      expect(player.positionRestored).toBe(false);
      audio.duration = 3;
      audio.dispatchEvent(new Event("durationchange"));
      expect(player.snapshot().timeMs).toBe(3000);
      expect(player.positionRestored).toBe(true);
    } finally {
      player.dispose();
    }
  });
  it("runs a clock only during playback or a sleep timer", async () => {
    vi.useFakeTimers();
    const audio = new AudioStub();
    const player = new ReadingPlayer(
      audio as unknown as HTMLAudioElement,
      sentences,
    );
    try {
      expect(vi.getTimerCount()).toBe(0);
      await player.play();
      audio.dispatchEvent(new Event("playing"));
      expect(vi.getTimerCount()).toBe(1);
      player.pause();
      expect(vi.getTimerCount()).toBe(0);
      player.setSleep(1);
      player.setSleep(2);
      expect(vi.getTimerCount()).toBe(1);
      vi.setSystemTime(Date.now() - 60_000);
      vi.advanceTimersByTime(120_000);
      expect(player.snapshot().sleepUntil).not.toBeNull();
      vi.advanceTimersByTime(60_000);
      expect(player.snapshot().sleepUntil).toBeNull();
      expect(vi.getTimerCount()).toBe(0);
      await player.play();
      audio.dispatchEvent(new Event("error"));
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      player.dispose();
    }
  });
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
    "notifies the reader only when the complete audio ends, not at a " +
      "sentence boundary",
    () => {
      const audio = new AudioStub(),
        ended = vi.fn();
      const p = new ReadingPlayer(
        audio as unknown as HTMLAudioElement,
        sentences,
        () => () => {},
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
      throw new DOMException("gesture required", "NotAllowedError");
    };
    const p = new ReadingPlayer(
      audio as unknown as HTMLAudioElement,
      sentences,
    );
    await expect(p.play()).rejects.toThrow("Tap Play to start the audio.");
    expect(p.snapshot().error).toBe("Tap Play to start the audio.");
    expect(p.snapshot().playing).toBe(false);
    p.dispose();
  });
  it("ignores an old play rejection after starting newer audio", async () => {
    const audio = new AudioStub();
    const player = new ReadingPlayer(
      audio as unknown as HTMLAudioElement,
      sentences,
    );
    try {
      let reject!: (reason: Error) => void;
      vi.spyOn(audio, "play").mockImplementationOnce(
        () => new Promise<void>((_, fail) => (reject = fail)),
      );
      const first = player.play();
      player.pause();
      await player.play();
      reject(new DOMException("interrupted", "AbortError"));
      await first;
      expect(player.snapshot()).toMatchObject({ playing: true, error: "" });
    } finally {
      player.dispose();
    }
  });
  it("keeps cancelled clips from seeking or playing later", async () => {
    const audio = new AudioStub();
    let prepared!: () => void;
    const native = Object.assign(audio, {
      prepareClipSeek: (seek: () => void) =>
        new Promise<void>((resolve) => {
          prepared = () => {
            seek();
            resolve();
          };
        }),
    });
    const player = new ReadingPlayer(
      native as unknown as HTMLAudioElement,
      sentences,
    );
    try {
      const first = player.clip(1000, 3000);
      player.pause();
      prepared();
      await first;
      expect(audio.currentTime).toBe(0);
      expect(audio.paused).toBe(true);
    } finally {
      player.dispose();
    }
  });
  it("arms intensive mode after the backward clip seek", async () => {
    const audio = new AudioStub();
    const boundaries: (number | null)[] = [];
    const native = Object.assign(audio, {
      setPlaybackBoundary: (ms: number | null) => boundaries.push(ms),
      prepareClipSeek: async (seek: () => void) => {
        seek();
        expect(boundaries.at(-1)).toBeNull();
        audio.currentTime = 3;
        audio.dispatchEvent(new Event("timeupdate"));
        audio.currentTime = 1;
      },
    });
    const player = new ReadingPlayer(
      native as unknown as HTMLAudioElement,
      sentences,
    );
    try {
      player.setIntensive(true);
      await player.clip(1000, 3000);
      expect(boundaries.at(-1)).toBe(3000);
      expect(audio.paused).toBe(false);
      expect(audio.currentTime).toBe(1);
    } finally {
      player.dispose();
    }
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
      finished,
    );
    p.setIntensive(intensive);
    if (intensive) await p.play();
    else await p.clip(0, 3000);
    audio.currentTime = 3;
    audio.paused = true;
    audio.ended = true;
    audio.dispatchEvent(new Event("timeupdate"));
    audio.dispatchEvent(new Event("ended"));
    // A later bridge snapshot may repeat the ended event after a seek response.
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
