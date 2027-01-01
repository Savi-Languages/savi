import { describe, expect, it, vi } from "vitest";
import { SentencePreview } from "./sentencePreview";

class AudioStub extends EventTarget {
  currentTime = 0;
  duration = 20;
  paused = true;
  ended = false;
  seeking = false;
  boundaries: Array<number | null> = [];

  async play() {
    this.paused = false;
  }

  pause() {
    this.paused = true;
  }

  setPlaybackBoundary(ms: number | null) {
    this.boundaries.push(ms);
  }
}

describe("sentence preview", () => {
  function deferredBrowser() {
    const audio = new AudioStub();
    Reflect.set(audio, "setPlaybackBoundary", undefined);
    let resolve!: () => void;
    let reject!: (e: Error) => void;
    const waiting = new Promise<void>((ok, fail) => {
      resolve = ok;
      reject = fail;
    });
    audio.play = () => {
      audio.paused = false;
      return waiting;
    };
    const preview = new SentencePreview(audio as unknown as HTMLAudioElement);
    const heard = vi.fn();
    const pending = preview.play(0, 1000, heard);
    audio.currentTime = 0.2;
    preview.tick(true);
    expect(heard).not.toHaveBeenCalled();
    return { audio, preview, heard, pending, resolve, reject };
  }

  it.each([false, true])(
    "retains live progress when a boundary pauses pending play (abort %s)",
    async (abort) => {
      const { audio, preview, heard, pending, resolve, reject } =
        deferredBrowser();
      audio.pause = () => {
        audio.paused = true;
        if (abort) reject(new DOMException("Stopped at cue", "AbortError"));
      };
      audio.currentTime = 1.01;
      preview.tick();
      expect(audio.currentTime).toBe(1);
      expect(audio.paused).toBe(true);
      expect(heard).not.toHaveBeenCalled();
      if (!abort) resolve();
      await pending;
      preview.tick(true);
      expect(heard).toHaveBeenCalledTimes(1);
    },
  );

  it.each(["interrupted", "seeking", "paused", "late", "decode", "media"])(
    "does not credit pending playback after %s",
    async (reason) => {
      const { audio, preview, heard, pending, reject } = deferredBrowser();
      if (reason === "media") Reflect.set(audio, "error", { code: 3 });
      audio.seeking = reason === "seeking";
      audio.paused = reason === "paused";
      audio.currentTime = reason === "late" ? 1.5 : 1;
      if (reason !== "interrupted") preview.tick(true);
      const name = reason === "decode" ? "NotSupportedError" : "AbortError";
      reject(new DOMException("Interrupted", name));
      await expect(pending).rejects.toMatchObject({ name });
      expect(heard).not.toHaveBeenCalled();
    },
  );

  it.each(["resolve", "abort", "replace"])(
    "discards progress after cancellation at the boundary (%s)",
    async (later) => {
      const { audio, preview, heard, pending, resolve, reject } =
        deferredBrowser();
      audio.currentTime = 1;
      preview.tick(true);
      if (later === "replace") {
        audio.play = async () => {
          audio.paused = false;
        };
        await preview.play(2000, 3000);
      } else preview.cancel();
      if (later === "resolve") resolve();
      else reject(new DOMException("Superseded", "AbortError"));
      await pending;
      expect(heard).not.toHaveBeenCalled();
      expect(preview.isActive()).toBe(later === "replace");
    },
  );

  it.each([
    [1.001, true, false, false, 1],
    [1.05, false, false, false, 1],
    [1.05, true, true, false, 0],
    [1.05, true, false, true, 0],
    [1.8, true, false, false, 0],
  ] as const)(
    "late sample %s (event %s, seeking %s, native %s)",
    async (time, observed, seeking, native, count) => {
      const audio = new AudioStub();
      if (!native) Reflect.set(audio, "setPlaybackBoundary", undefined);
      const preview = new SentencePreview(audio as unknown as HTMLAudioElement);
      const heard = vi.fn();
      await preview.play(0, 1000, heard);
      // First clock sample arrives after a busy frame crossed the stop.
      audio.currentTime = time;
      audio.seeking = seeking;
      preview.tick(observed);
      preview.tick(true);
      expect(heard).toHaveBeenCalledTimes(count);
      if (!native) {
        expect(audio.currentTime).toBe(1);
        expect(audio.paused).toBe(true);
      }
    },
  );

  it.each([false, true])(
    "requires more than seek jitter for recall (native %s)",
    async (native) => {
      const audio = new AudioStub();
      if (!native) Reflect.set(audio, "setPlaybackBoundary", undefined);
      const preview = new SentencePreview(audio as unknown as HTMLAudioElement);
      const heard = vi.fn();
      await preview.play(2000, 3500, heard);
      if (native) {
        audio.currentTime = 19;
        preview.tick(true);
      }
      for (const time of [2, 2.000722622, 2.01]) {
        audio.currentTime = time;
        preview.tick(true);
      }
      audio.seeking = true;
      audio.currentTime = 2.25;
      preview.tick(true);
      audio.seeking = false;
      audio.paused = true;
      preview.tick(true);
      expect(heard).not.toHaveBeenCalled();
      audio.paused = false;
      preview.tick(true);
      preview.tick();
      expect(heard).toHaveBeenCalledTimes(1);
      audio.currentTime = 3.55;
      preview.tick(true);
      expect(audio.currentTime).toBe(3.5);
      expect(audio.paused).toBe(true);
    },
  );

  it("drops progress on cancel, replacement and boundary end", async () => {
    const audio = new AudioStub();
    const preview = new SentencePreview(audio as unknown as HTMLAudioElement);
    const heard = vi.fn();
    await preview.play(1000, 1500, heard);
    preview.cancel();
    audio.currentTime = 1.2;
    preview.tick(true);
    await preview.play(1000, 1500, heard);
    await preview.play(1000, 1500);
    audio.currentTime = 1.3;
    preview.tick(true);
    await preview.play(1000, 1500, heard);
    audio.ended = true;
    preview.consumeEnded();
    preview.tick(true);
    expect(heard).not.toHaveBeenCalled();
  });

  it("keeps the newer boundary after a late play rejection", async () => {
    const audio = new AudioStub();
    let reject!: (reason: Error) => void;
    const first = new Promise<void>((_, no) => {
      reject = no;
    });
    audio.play = vi
      .fn()
      .mockReturnValueOnce(first)
      .mockResolvedValue(undefined);
    const preview = new SentencePreview(audio as unknown as HTMLAudioElement);
    const earlier = preview.play(500, 1500);
    await preview.play(2000, 3500);
    reject(Error("interrupted"));
    await earlier;
    expect(audio.boundaries.at(-1)).toBe(3500);
    expect(preview.isActive()).toBe(true);
  });

  it(
    "treats a native line-boundary " + "ended event as preview completion",
    async () => {
      const audio = new AudioStub();
      const preview = new SentencePreview(audio as unknown as HTMLAudioElement);

      await preview.play(18_000, 20_000);
      expect(audio.currentTime).toBe(18);
      expect(audio.boundaries.at(-1)).toBe(20_000);

      audio.currentTime = 20;
      audio.paused = true;
      audio.ended = true;
      preview.tick(true);

      expect(preview.consumeEnded()).toBe(true);
      expect(audio.boundaries.at(-1)).toBeNull();
    },
  );

  it(
    "allows real episode completion after normal playback replaces a " +
      "preview",
    async () => {
      const audio = new AudioStub();
      const preview = new SentencePreview(audio as unknown as HTMLAudioElement);

      await preview.play(4_000, 7_000);
      audio.currentTime = 7;
      preview.tick(true);
      expect(preview.consumeEnded()).toBe(true);

      preview.observePlay();

      expect(preview.consumeEnded()).toBe(false);
    },
  );

  it(
    "does not stop a new preview on a " + "delayed pre-seek native update",
    async () => {
      const audio = new AudioStub();
      audio.currentTime = 19;
      audio.play = vi.fn().mockResolvedValue(undefined);
      const preview = new SentencePreview(audio as unknown as HTMLAudioElement);

      await preview.play(4_000, 7_000);
      audio.currentTime = 19;
      audio.paused = true;
      preview.tick(true);

      expect(audio.boundaries.at(-1)).toBe(7_000);
      expect(preview.consumeEnded()).toBe(true);
    },
  );
});
