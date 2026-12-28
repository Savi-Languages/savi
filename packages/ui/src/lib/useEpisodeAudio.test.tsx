// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
const resolve = vi.hoisted(() => vi.fn());
vi.mock("./audioSource", () => ({ resolveAudioUrl: resolve }));
vi.mock("./instances", () => ({ daemonApi: { baseUrl: "local" } }));
import { useEpisodeAudio } from "./useEpisodeAudio";
const ep = {
  id: "ep",
  source: "drive",
  title: "title",
  drive: { audioFileId: "file", audioRevision: "v1" },
} as any;
afterEach(() => {
  cleanup();
  resolve.mockReset();
});
it(
  "100 library refreshes and a title change never reacquire/revoke playing " +
    "audio",
  async () => {
    const revoke = vi.fn();
    resolve.mockResolvedValue({ url: "blob:one", revoke });
    const { rerender, result, unmount } = renderHook(
      ({ episode }) => useEpisodeAudio(episode, "a", 0, vi.fn()),
      { initialProps: { episode: ep } },
    );
    await waitFor(() => expect(result.current).toBe("blob:one"));
    for (let i = 0; i < 100; i++)
      rerender({
        episode: { ...ep, title: String(i), drive: { ...ep.drive } },
      });
    expect(resolve).toHaveBeenCalledTimes(1);
    expect(revoke).not.toHaveBeenCalled();
    rerender({
      episode: { ...ep, drive: { ...ep.drive, audioRevision: "v2" } },
    });
    await waitFor(() => expect(resolve).toHaveBeenCalledTimes(2));
    expect(revoke).toHaveBeenCalledTimes(1);
    unmount();
    expect(revoke).toHaveBeenCalledTimes(2);
  },
);
it("changes transport with the same file and revision", async () => {
  resolve.mockImplementation(async (e) => ({ url: "blob:" + e.playback }));
  const { rerender, result } = renderHook(
    ({ playback }) => useEpisodeAudio({ ...ep, playback }, "a", 0, vi.fn()),
    { initialProps: { playback: "saved" } },
  );
  await waitFor(() => expect(result.current).toBe("blob:saved"));
  rerender({ playback: "drive" });
  await waitFor(() => expect(result.current).toBe("blob:drive"));
});
it("revokes a late prior-account result and never publishes it", async () => {
  let finish!: (x: any) => void;
  const revoke = vi.fn();
  resolve.mockImplementationOnce(() => new Promise((r) => (finish = r)));
  const { rerender, result } = renderHook(
    ({ owner }) => useEpisodeAudio(ep, owner, 0, vi.fn()),
    { initialProps: { owner: "a" } },
  );
  resolve.mockResolvedValue({ url: "blob:new" });
  rerender({ owner: "b" });
  await waitFor(() => expect(result.current).toBe("blob:new"));
  await act(async () => finish({ url: "blob:old", revoke }));
  expect(revoke).toHaveBeenCalledOnce();
  expect(result.current).toBe("blob:new");
});

it(
  "keeps daemon audio stable when a library poll corrects duration or line " +
    "count",
  async () => {
    const local = {
      ...ep,
      source: "daemon",
      drive: undefined,
      captureId: "capture",
      durationMs: 1000,
      lineCount: 1,
    };
    resolve.mockResolvedValue({ url: "http://local/audio/capture" });
    const { rerender, result } = renderHook(
      ({ episode }) => useEpisodeAudio(episode, "a", 0, vi.fn()),
      { initialProps: { episode: local } },
    );
    await waitFor(() =>
      expect(result.current).toBe("http://local/audio/capture"),
    );
    rerender({ episode: { ...local, durationMs: 2000, lineCount: 2 } });
    expect(result.current).toBe("http://local/audio/capture");
    expect(resolve).toHaveBeenCalledTimes(1);
  },
);
