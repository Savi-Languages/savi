import { AudioStub, sentences } from "./readingPlayer.testFixtures";
import { describe, it, expect, vi } from "vitest";
import { ReadingPlayer } from "./readingPlayer";

describe("reading audio", () => {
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
});
