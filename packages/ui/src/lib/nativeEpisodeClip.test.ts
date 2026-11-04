import { beforeEach, expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({
  resolve: vi.fn(),
  create: vi.fn(),
  dispose: vi.fn(),
}));
vi.mock("./audioSource", () => ({
  resolveAudioUrl: (...args: unknown[]) => m.resolve(...args),
}));
vi.mock("./playbackElement", () => ({
  createPlaybackAudio: (...args: unknown[]) => m.create(...args),
  disposePlaybackAudio: (...args: unknown[]) => m.dispose(...args),
}));
import { playNativeEpisodeClip } from "./nativeEpisodeClip";
const episode = {} as never;
beforeEach(() => vi.resetAllMocks());
it(
  "uses original native audio with exact line boundaries and releases it " +
    "on end",
  async () => {
    const audio = Object.assign(new EventTarget(), {
        load: vi.fn(),
        play: vi.fn().mockResolvedValue(undefined),
      }),
      revoke = vi.fn();
    m.resolve.mockResolvedValue({ url: "file:///recording.m4a", revoke });
    m.create.mockReturnValue(audio);
    const clip = await playNativeEpisodeClip(episode, 12500, 14500, () => true);
    expect(m.create).toHaveBeenCalledWith("file:///recording.m4a", {
      startMs: 12500,
      endMs: 14500,
    });
    expect(audio.play).toHaveBeenCalledOnce();
    audio.dispatchEvent(new Event("ended"));
    clip.stop();
    expect(m.dispose).toHaveBeenCalledTimes(1);
    expect(revoke).toHaveBeenCalledTimes(1);
  },
);
it(
  "does not play a download that completed " +
    "after navigation or another tap",
  async () => {
    const revoke = vi.fn();
    m.resolve.mockResolvedValue({ url: "file:///late.m4a", revoke });
    await expect(
      playNativeEpisodeClip(episode, 0, 1000, () => false),
    ).rejects.toThrow("cancelled");
    expect(m.create).not.toHaveBeenCalled();
    expect(revoke).toHaveBeenCalledOnce();
  },
);
