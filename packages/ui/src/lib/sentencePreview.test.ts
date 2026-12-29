import { describe, expect, it, vi } from "vitest";
import { SentencePreview } from "./sentencePreview";

class AudioStub extends EventTarget {
  currentTime = 0;
  duration = 20;
  paused = true;
  ended = false;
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
