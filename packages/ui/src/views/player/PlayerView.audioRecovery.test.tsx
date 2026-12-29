// @vitest-environment jsdom
import {
  installPlayerFixture,
  playerMocks,
  episode,
  flush,
  mount,
  play,
  armSleepTimer,
} from "./playerTestFixture";
import PlayerView from "../PlayerView";
import { PlaybackHandoff } from "../../lib/playbackHandoff";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

installPlayerFixture();

it(
  "the recovery guard is released even " +
    "when the reloaded play() never settles",
  async () => {
    const { media } = await mount();
    media.metadata();
    play();
    media.at(30);
    const el = playerMocks.state.audio!;
    // After the reload, play() hangs forever (a network error after
    // metadata never settles the pending promise).
    el.play = vi.fn(() => new Promise<void>(() => {}));
    media.fail(4);
    await flush();
    const loads = (el.load as ReturnType<typeof vi.fn>).mock.calls.length;
    // A user Retry must still be able to reload.
    media.fail(4); // inside the auto-retry window → shown, not auto-recovered
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Retry audio" }));
    await flush();
    expect((el.load as ReturnType<typeof vi.fn>).mock.calls.length).toBe(
      loads + 1,
    );
  },
);

it("Retry re-resolves the audio URL when it never loaded", async () => {
  const src = await import("../../lib/audioSource");
  const resolve = vi
    .spyOn(src, "resolveAudioUrl")
    .mockRejectedValueOnce(new Error("mint failed"));
  render(
    <PlayerView episode={episode} onBack={() => {}} onSynthesis={() => {}} />,
  );
  await flush();
  fireEvent.click(screen.getByRole("button", { name: "Retry audio" }));
  await flush();
  expect(resolve).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole("button", { name: "Retry audio" })).toBeNull();
});

describe("PlayerView over the streaming player", () => {
  const stream = playerMocks.state.stream;

  it(
    "streams when the browser can — no <audio src>, " +
      "the library's length handed over",
    async () => {
      stream.supported = true;
      const src = await import("../../lib/audioSource");
      const resolve = vi.spyOn(src, "resolveAudioUrl");
      await mount();
      expect(stream.instances).toHaveLength(1);
      expect(stream.instances[0].opts.knownDurationMs).toBe(1_200_000);
      expect(playerMocks.state.audio!.getAttribute("src")).toBeNull();
      expect(resolve).not.toHaveBeenCalled();
    },
  );

  it(
    "a file that can't be streamed (plain " + "MP4) plays through <audio src>",
    async () => {
      stream.supported = true;
      stream.startResult = false;
      await mount();
      expect(stream.destroyed).toBe(1);
      expect(playerMocks.state.audio!.getAttribute("src")).toBe("blob:episode");
    },
  );

  it(
    "a stream that can't even start (head fetch failed) falls back too, " +
      "rather than showing an error",
    async () => {
      stream.supported = true;
      stream.startResult = "throw";
      await mount();
      expect(playerMocks.state.audio!.getAttribute("src")).toBe("blob:episode");
      expect(screen.queryByText(/Audio failed to load/)).toBeNull();
    },
  );

  it(
    "recovery restarts the stream instead " + "of load()-ing a MediaSource URL",
    async () => {
      stream.supported = true;
      const { media } = await mount();
      media.metadata();
      play();
      media.at(300);
      media.fail(4); // auto-recovers
      await flush();
      expect(stream.restarts).toBe(1);
      expect(playerMocks.state.audio!.load).not.toHaveBeenCalled();
      // The reload restores where the listener was.
      media.metadata();
      await flush();
      expect(media.m.currentTime).toBe(300);
    },
  );

  it("Retry on a failed stream restarts it too", async () => {
    stream.supported = true;
    const { media } = await mount();
    media.metadata();
    play();
    media.at(30);
    media.fail(4); // auto-recovery: the first restart
    await flush();
    media.fail(4); // inside the auto-retry window: shown, with Retry
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Retry audio" }));
    await flush();
    expect(stream.restarts).toBe(2);
  });

  it(
    "a stream that keeps failing falls back to <audio src> at the same spot, " +
      "still playing",
    async () => {
      stream.supported = true;
      const { media } = await mount();
      media.metadata();
      play();
      media.at(300);
      await act(async () =>
        stream.instances[0].opts.onFatal(new Error("offline")),
      );
      await flush();
      expect(stream.destroyed).toBe(1);
      expect(playerMocks.state.audio!.getAttribute("src")).toBe("blob:episode");
      media.metadata(); // the plain file loads
      await flush();
      expect(media.m.currentTime).toBe(300);
      expect(playerMocks.state.audio!.play).toHaveBeenCalled();
    },
  );
});

it(
  "the full-episode blob URL from a " +
    "mid-stream fallback is released on unmount",
  async () => {
    playerMocks.state.stream.supported = true;
    const src = await import("../../lib/audioSource");
    const revoke = vi.fn();
    vi.spyOn(src, "resolveAudioUrl").mockResolvedValue({
      url: "blob:fallback",
      revoke,
    });
    const { media, unmount } = await mount();
    media.metadata();
    play();
    media.at(300);
    await act(async () =>
      playerMocks.state.stream.instances[0].opts.onFatal(new Error("offline")),
    );
    await flush();
    expect(playerMocks.state.audio!.getAttribute("src")).toBe("blob:fallback");
    expect(revoke).not.toHaveBeenCalled(); // still playing it
    unmount();
    expect(revoke).toHaveBeenCalledTimes(1); // was 0
  },
);

async function queueFallbackPlay(handoff?: PlaybackHandoff) {
  playerMocks.state.stream.supported = true;
  const { media } = await mount({ handoff });
  media.metadata();
  play();
  armSleepTimer();
  const audio = playerMocks.state.audio!;
  act(() => {
    playerMocks.state.stream.instances[0].opts.onFatal(new Error("offline"));
    vi.setSystemTime(Date.now() + 301_000);
    window.dispatchEvent(new Event("pageshow"));
  });
  play();
  expect(audio.play).toHaveBeenCalledOnce();
  await flush();
  return { audio, media };
}

it("retains a new Play while the fallback source is pending", async () => {
  const { audio, media } = await queueFallbackPlay();
  act(() => media.metadata());
  expect(audio.play).toHaveBeenCalledTimes(2);
  expect(media.m.paused).toBe(false);
});

it("cancels queued Play even after a late pause from the stream", async () => {
  const { audio, media } = await queueFallbackPlay();
  fireEvent.pause(audio);
  fireEvent.click(screen.getByRole("button", { name: "Pause" }));
  act(() => media.metadata());
  expect(audio.play).toHaveBeenCalledOnce();
  expect(media.m.paused).toBe(true);
});

it("a recap cancels playback queued on a stalled episode", async () => {
  const handoff = new PlaybackHandoff();
  const { audio, media } = await queueFallbackPlay(handoff);
  act(() => handoff.playRecap());
  act(() => media.metadata());
  expect(audio.play).toHaveBeenCalledOnce();
  expect(media.m.paused).toBe(true);
});

it("returns to Play after a blocked fallback resume", async () => {
  const { audio, media } = await queueFallbackPlay();
  vi.mocked(audio.play).mockRejectedValueOnce(
    new DOMException("Gesture required", "NotAllowedError"),
  );
  act(() => media.metadata());
  await flush();
  expect(screen.getByRole("button", { name: "Retry audio" })).toBeTruthy();
  play();
  expect(media.m.paused).toBe(false);
  expect(screen.queryByRole("button", { name: "Retry audio" })).toBeNull();
});

it.each([
  { action: "Play", pauseAgain: false },
  { action: "Pause", pauseAgain: true },
])(
  "the on-screen $action intent survives Retry finishing",
  async ({ pauseAgain }) => {
    const source = await import("../../lib/audioSource");
    let releaseToken!: () => void;
    const token = new Promise<boolean>((resolve) => {
      releaseToken = () => resolve(true);
    });
    const prime = vi
      .spyOn(source, "primeServiceWorkerToken")
      .mockReturnValueOnce(token);
    try {
      const { media } = await mount();
      act(() => media.metadata());
      const audio = playerMocks.state.audio!;
      vi.mocked(audio.play).mockRejectedValueOnce(
        new DOMException("Gesture required", "NotAllowedError"),
      );
      play();
      await flush();
      expect(media.m.error).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Retry audio" }));
      expect(prime).toHaveBeenCalledOnce();
      expect(audio.load).not.toHaveBeenCalled();

      play();
      expect(media.m.paused).toBe(false);
      if (pauseAgain) {
        vi.mocked(audio.pause).mockImplementationOnce(() => {
          media.m.paused = true;
        });
        fireEvent.click(screen.getByRole("button", { name: "Pause" }));
        expect(media.m.paused).toBe(true);
        fireEvent.pause(audio);
      }

      releaseToken();
      await flush();
      expect(audio.load).toHaveBeenCalledOnce();
      expect(audio.play).toHaveBeenCalledTimes(pauseAgain ? 2 : 3);
      expect(media.m.paused).toBe(pauseAgain);
    } finally {
      prime.mockRestore();
    }
  },
);

it.each(["Retry audio", "Play", "Space"])(
  "%s stays available after a visible media failure",
  async (action) => {
    const { media } = await mount();
    act(() => media.metadata());
    play();
    act(() => media.fail(1));
    const audio = playerMocks.state.audio!;
    expect(audio.error?.code).toBe(1);
    expect(screen.getByRole("button", { name: "Play" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry audio" })).toBeTruthy();

    if (action === "Space") fireEvent.keyDown(window, { key: " " });
    else fireEvent.click(screen.getByRole("button", { name: action }));
    await flush();
    expect(audio.load).toHaveBeenCalledOnce();
    expect(audio.play).toHaveBeenCalledTimes(action === "Retry audio" ? 1 : 2);
    expect(media.m.paused).toBe(action === "Retry audio");
    if (action === "Retry audio") play();
    expect(media.m.paused).toBe(false);
  },
);
