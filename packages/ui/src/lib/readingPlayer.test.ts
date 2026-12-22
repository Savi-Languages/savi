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
describe("reading audio", () => {
  it("never requests one byte past a local recording when rewinding from the end", async () => {
    const audio = Object.assign(new AudioStub(), {
      currentSrc: "blob:http://localhost/recording", duration: 12,
    });
    const p = new ReadingPlayer(audio as unknown as HTMLAudioElement, sentences);
    audio.dispatchEvent(new Event("loadedmetadata"));
    p.seek(12000);
    expect(audio.currentTime).toBeLessThan(12);
    expect(audio.currentTime).toBeGreaterThanOrEqual(11.99);
    audio.dispatchEvent(new Event("timeupdate"));
    expect(p.snapshot().timeMs).toBe(12000);
    p.seek(p.snapshot().timeMs - 10000);
    await p.play();
    expect(audio.currentTime).toBe(2);
    expect(p.snapshot().playing).toBe(true);
    p.dispose();
  });

  it("restarts normally when Play is pressed at the local file boundary", async () => {
    const audio = Object.assign(new AudioStub(), {
      currentSrc: "blob:http://localhost/recording", duration: 12,
    });
    const p = new ReadingPlayer(audio as unknown as HTMLAudioElement, sentences);
    audio.dispatchEvent(new Event("loadedmetadata"));
    p.seek(12000);
    await p.play();
    expect(audio.currentTime).toBe(0);
    expect(p.snapshot().timeMs).toBe(0);
    expect(p.snapshot().playing).toBe(true);
    p.dispose();
  });

  it("keeps a final sentence boundary without seeking past the blob", async () => {
    const audio = Object.assign(new AudioStub(), {
      currentSrc: "blob:http://localhost/recording", duration: 7,
    });
    const p = new ReadingPlayer(audio as unknown as HTMLAudioElement, sentences);
    p.setIntensive(true);
    await p.playFromSentence(1);
    audio.currentTime = 7;
    audio.dispatchEvent(new Event("timeupdate"));
    expect(audio.paused).toBe(true);
    expect(audio.currentTime).toBeLessThan(7);
    expect(p.snapshot().timeMs).toBe(7000);
    await p.play();
    expect(audio.paused).toBe(true);
    p.dispose();
  });

  it("waits for a backward seek from the end before resuming", async () => {
    const audio = Object.assign(new AudioStub(), { seeking: true });
    audio.currentTime = audio.duration;
    const p = new ReadingPlayer(audio as unknown as HTMLAudioElement, sentences);
    const play = vi.spyOn(audio, "play");
    audio.dispatchEvent(new Event("loadedmetadata"));
    p.seek(10000);
    const pending = p.play();
    expect(play).not.toHaveBeenCalled();
    audio.dispatchEvent(new Event("seeked"));
    expect(play).not.toHaveBeenCalled();
    audio.seeking = false;
    audio.dispatchEvent(new Event("seeked"));
    await pending;
    expect(play).toHaveBeenCalledTimes(1);
    expect(audio.currentTime).toBe(10);
    expect(p.snapshot().playing).toBe(true);
    p.dispose();
  });

  it("honors an expired sleep timer when seeked beats the next tick", async () => {
    vi.useFakeTimers();
    const audio = Object.assign(new AudioStub(), { seeking: true });
    audio.currentTime = audio.duration;
    const p = new ReadingPlayer(audio as unknown as HTMLAudioElement, sentences);
    const play = vi.spyOn(audio, "play");
    audio.dispatchEvent(new Event("loadedmetadata"));
    p.setSleep(1);
    p.seek(10000);
    const pending = p.play();
    vi.setSystemTime(Date.now() + 61000);
    audio.seeking = false;
    audio.dispatchEvent(new Event("seeked"));
    await pending;
    expect(play).not.toHaveBeenCalled();
    expect(p.snapshot().sleepUntil).toBeNull();
    p.dispose();
  });

  it.each(["pause", "seek", "sleep", "error", "emptied", "abort", "dispose"])(
    "does not restart a pending end-of-file seek after %s",
    async (action) => {
      vi.useFakeTimers();
      const audio = Object.assign(new AudioStub(), { seeking: true });
      audio.currentTime = audio.duration;
      const p = new ReadingPlayer(audio as unknown as HTMLAudioElement, sentences);
      const play = vi.spyOn(audio, "play");
      audio.dispatchEvent(new Event("loadedmetadata"));
      p.seek(10000);
      const pending = p.play();
      if (action === "pause") p.pause();
      else if (action === "seek") p.seek(5000);
      else if (action === "sleep") {
        p.setSleep(1);
        vi.setSystemTime(Date.now() + 61000);
        p.tick();
      } else if (action === "dispose") p.dispose();
      else audio.dispatchEvent(new Event(action));
      await pending;
      audio.seeking = false;
      audio.dispatchEvent(new Event("seeked"));
      expect(play).not.toHaveBeenCalled();
      if (action !== "dispose") p.dispose();
    },
  );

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

  it("replays the current sentence, restores slow replay speed, and honors silence", async () => {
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
  });
  it("does not cancel a previous-sentence replay on a delayed native pause update", async () => {
    const audio = new AudioStub(),
      boundaries: (number | null)[] = [],
      native = audio as unknown as HTMLAudioElement & {
        setPlaybackBoundary: (ms: number | null) => void;
      };
    native.setPlaybackBoundary = (ms) => boundaries.push(ms);
    // Capacitor resolves play() before its native `playing` state event crosses
    // back into the WebView.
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
  });
  it("keeps half-speed replay active through a delayed boundary-position update", async () => {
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
  });
  it("pauses intensive listening at each sentence and continues at the next real start", async () => {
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
  });
  it("starts a selected passage and continues unless sentence mode is enabled", async () => {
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
  });
  it("does not cancel a selected sentence on a delayed native pre-seek update", async () => {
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
  });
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
  it("notifies the reader only when the complete audio ends, not at a sentence boundary", () => {
    const audio = new AudioStub(), ended = vi.fn();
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
  });
  it("expires sleep by wall clock after background suspension and clears audio holds on disposal", async () => {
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
  });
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
it("honors a native boundary stop even when the webview observes it after audio already paused", async () => {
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
});

it("keeps intensive study and replay on the sentence just heard at an adjacent boundary", async () => {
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
});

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
it("finishes intensive listening at the end of the file without restarting audio", async () => {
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
});

it.each([true, false])(
  "does not advance an episode after native timeupdate consumes a sentence boundary (intensive=%s)",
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
