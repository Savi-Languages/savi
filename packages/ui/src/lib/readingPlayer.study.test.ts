import { AudioStub, sentences } from "./readingPlayer.testFixtures";
import { describe, it, expect, vi } from "vitest";
import { captionDialoguePositions } from "./captionDialogue";
import { ReadingPlayer } from "./readingPlayer";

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
    0,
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
    audio.currentTime = 2.6;
    player.tick();
    expect(player.snapshot()).toMatchObject({ active: 1, waiting: true });
    await player.play();
    expect(audio.currentTime).toBe(3.65);
    player.seek(2800);
    await player.replay();
    expect(audio.currentTime).toBe(0.65);
    player.seek(4200);
    await player.replay(false, true);
    expect(audio.currentTime).toBe(0.65);
  } finally {
    player.dispose();
  }
});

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
      expect(audio.currentTime).toBe(3.65);
      expect(audio.playbackRate).toBe(0.75);
      audio.currentTime = 7.2;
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
      expect(audio.currentTime).toBe(0.65);
      expect(boundaries.at(-1)).toBe(3200);

      // Native pause/seek events cross the Capacitor bridge separately. The
      // pause event can still report the pre-seek position after replay starts.
      audio.currentTime = 6.5;
      audio.paused = true;
      audio.dispatchEvent(new Event("pause"));

      expect(audio.pauseCalls).toBe(1);
      expect(boundaries.at(-1)).toBe(3200);

      audio.currentTime = 1;
      audio.paused = false;
      audio.dispatchEvent(new Event("playing"));
      audio.currentTime = 3.2;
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
      expect(audio.currentTime).toBe(3.65);
      expect(audio.playbackRate).toBe(0.75);

      audio.currentTime = 7.2;
      audio.paused = true;
      audio.dispatchEvent(new Event("pause"));

      expect(audio.pauseCalls).toBe(1);
      expect(audio.playbackRate).toBe(0.75);

      audio.currentTime = 4;
      audio.paused = false;
      audio.dispatchEvent(new Event("playing"));
      audio.currentTime = 7.2;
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
      audio.currentTime = 3.2;
      p.tick();
      expect(audio.paused).toBe(true);
      expect(p.snapshot().waiting).toBe(true);
      await p.play();
      expect(audio.currentTime).toBe(3.65);
      audio.currentTime = 7.2;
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
      expect(audio.currentTime).toBe(0.65);
      audio.currentTime = 3.1;
      p.tick();
      expect(audio.paused).toBe(false);
      p.setIntensive(true);
      await p.playFromSentence(1);
      audio.currentTime = 7.2;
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
      expect(boundaries.at(-1)).toBe(3200);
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
    expect(boundaries.at(-1)).toBe(3200);
    p.setSleep(5);
    expect(sleep.at(-1)).toBeGreaterThan(Date.now());
    audio.currentTime = 3.2;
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
    audio.currentTime = 1.2;
    p.tick();
    await p.play();
    expect(audio.currentTime).toBe(1);
    audio.currentTime = 2.2;
    p.tick();
    expect(p.snapshot()).toMatchObject({ active: 1, waiting: true });
    p.dispose();
  },
);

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
    audio.currentTime = 3.2;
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

it("repeats the current passage until disabled without advancing", async () => {
  const audio = new AudioStub();
  const player = new ReadingPlayer(
    audio as unknown as HTMLAudioElement,
    sentences,
  );
  try {
    player.seek(4500);
    player.setRepeat(true);
    await player.play();
    audio.currentTime = 7.2;
    player.tick();
    expect(audio.currentTime).toBe(3.65);
    expect(audio.paused).toBe(false);
    player.setRepeat(false);
    audio.currentTime = 7.1;
    player.tick();
    expect(audio.currentTime).toBe(7.1);
    player.setRepeat(true);
    player.pause();
    expect(audio.paused).toBe(true);
  } finally {
    player.dispose();
  }
});

it.each([2, 5] as const)(
  "plays each passage %i times including the first play",
  async (count) => {
    const audio = new AudioStub();
    const p = new ReadingPlayer(
      audio as unknown as HTMLAudioElement,
      sentences,
    );
    try {
      p.seek(1000);
      p.setRepeat(count);
      await p.play();
      for (const [start, end, next] of [
        [0.65, 3.2, 3.65],
        [3.65, 7.2, 7.2],
      ]) {
        for (let i = 1; i <= count; i++) {
          audio.currentTime = end;
          p.tick();
          expect(audio.currentTime).toBe(i < count ? start : next);
        }
      }
      expect(p.snapshot().playing).toBe(true);
    } finally {
      p.dispose();
    }
  },
);
it(
  "handles a native pause at the clip " +
    "end and cancels repeats on a manual pause",
  async () => {
    const audio = new AudioStub();
    const p = new ReadingPlayer(
      audio as unknown as HTMLAudioElement,
      sentences,
    );
    try {
      p.seek(1000);
      p.setRepeat(2);
      await p.play();
      audio.currentTime = 3.2;
      audio.paused = true;
      audio.ended = true;
      audio.dispatchEvent(new Event("pause"));
      expect(audio.currentTime).toBe(0.65);
      audio.ended = false;
      p.pause();
      expect(audio.paused).toBe(true);
    } finally {
      p.dispose();
    }
  },
);
