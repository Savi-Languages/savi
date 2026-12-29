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
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { expect, it, vi } from "vitest";

installPlayerFixture();

function mockMediaSession() {
  const handlers = new Map<MediaSessionAction, MediaSessionActionHandler>();
  vi.stubGlobal(
    "MediaMetadata",
    class {
      constructor(init: MediaMetadataInit) {
        Object.assign(this, init);
      }
    },
  );
  const session = {
    metadata: null as MediaMetadata | null,
    playbackState: "none" as MediaSessionPlaybackState,
    setActionHandler(
      action: MediaSessionAction,
      handler: MediaSessionActionHandler | null,
    ) {
      if (handler) handlers.set(action, handler);
      else handlers.delete(action);
    },
  };
  Object.defineProperty(navigator, "mediaSession", {
    configurable: true,
    value: session,
  });
  return { session, handlers };
}

it.each([
  {
    name: "Play survives a late timer pause during recovery",
    startedPlaying: true,
    pauseAgain: false,
  },
  {
    name: "Pause supersedes Play during recovery",
    startedPlaying: true,
    pauseAgain: true,
  },
  {
    name: "Play resumes a recovery that started while paused",
    startedPlaying: false,
    pauseAgain: false,
  },
])("Media Session $name", async ({ startedPlaying, pauseAgain }) => {
  const source = await import("../../lib/audioSource");
  let releaseToken!: () => void;
  const token = new Promise<boolean>((resolve) => {
    releaseToken = () => resolve(true);
  });
  const prime = vi
    .spyOn(source, "primeServiceWorkerToken")
    .mockReturnValueOnce(token);
  const { handlers } = mockMediaSession();
  try {
    const { media } = await mount();
    act(() => media.metadata());
    if (startedPlaying) play();
    armSleepTimer();
    const audio = playerMocks.state.audio!;
    vi.mocked(audio.pause).mockImplementation(() => {
      media.m.paused = true;
    });
    act(() => {
      media.fail();
      vi.setSystemTime(Date.now() + 301_000);
      window.dispatchEvent(new Event("pageshow"));
    });
    expect(prime).toHaveBeenCalledOnce();
    expect(audio.load).not.toHaveBeenCalled();
    act(() => handlers.get("play")!({ action: "play" }));
    if (pauseAgain) act(() => handlers.get("pause")!({ action: "pause" }));
    fireEvent.pause(audio);
    releaseToken();
    await flush();
    expect(audio.play).toHaveBeenCalledTimes(
      Number(startedPlaying) + Number(!pauseAgain),
    );
    expect(media.m.paused).toBe(pauseAgain);
  } finally {
    cleanup();
    Reflect.deleteProperty(navigator, "mediaSession");
    prime.mockRestore();
  }
});

it("uses the library folder for pre-stamp artist and art", async () => {
  const { session } = mockMediaSession();
  const view = render(
    <PlayerView
      episode={{ ...episode, show: null }}
      onBack={() => {}}
      onSynthesis={() => {}}
    />,
  );
  const setMediaInfo = vi.fn();
  Object.assign(view.container.querySelector("audio")!, { setMediaInfo });
  await flush();
  expect(session.metadata?.artist).toBe("Show");
  expect(playerMocks.showPoster).toHaveBeenCalledWith("Show", "Show");
  expect(session.metadata?.artwork).toEqual([{ src: "/Show.jpg" }]);
  expect(setMediaInfo).toHaveBeenLastCalledWith(
    expect.objectContaining({ artist: "Show", artworkUrl: "/Show.jpg" }),
  );
});

it("keeps a stamped title and its poster on Now Playing", async () => {
  const { session } = mockMediaSession();
  render(
    <PlayerView
      episode={{ ...episode, showId: "test:show", show: "Letters" }}
      onBack={() => {}}
      onSynthesis={() => {}}
    />,
  );
  await flush();
  expect(playerMocks.showPoster).toHaveBeenCalledWith("test:show", "Letters");
  expect(session.metadata).toMatchObject({
    title: "Ep",
    artist: "Letters",
    artwork: [{ src: "/Letters.jpg" }],
  });
});

it.each([
  { name: "Review", props: { competingAudio: true } },
  { name: "Reading", props: { hideCompactControls: true } },
])("ignores queued actions after $name takes focus", async ({ props }) => {
  const { session, handlers } = mockMediaSession();
  const view = await mount();
  const queuedPlay = handlers.get("play")!;
  const queuedSeek = handlers.get("seekto")!;
  session.playbackState = "playing";
  view.rerender(
    <PlayerView
      episode={episode}
      {...props}
      onBack={() => {}}
      onSynthesis={() => {}}
    />,
  );
  act(() => {
    queuedPlay({ action: "play" });
    queuedSeek({ action: "seekto", seekTime: 6 });
  });
  expect(view.media.m.paused).toBe(true);
  expect(view.media.m.currentTime).toBe(0);
  expect(session.metadata).toBeNull();
  expect(session.playbackState).toBe("none");
});

it("keeps replacement metadata and ignores stale actions", async () => {
  const { session, handlers } = mockMediaSession();
  const view = await mount();
  const queuedPlay = handlers.get("play")!;
  const replacement = new MediaMetadata({ title: "Other" });
  const playReplacement = vi.fn();
  session.metadata = replacement;
  session.playbackState = "playing";
  session.setActionHandler("play", playReplacement);
  act(() => queuedPlay({ action: "play" }));
  expect(view.media.m.paused).toBe(true);
  view.unmount();
  expect(session.metadata).toBe(replacement);
  expect(session.playbackState).toBe("playing");
  expect(handlers.get("play")).toBe(playReplacement);
});

it("releases metadata and playback state on dismissal", async () => {
  const { session, handlers } = mockMediaSession();
  const view = await mount();
  session.playbackState = "playing";
  view.unmount();
  expect(session.metadata).toBeNull();
  expect(session.playbackState).toBe("none");
  expect(handlers.size).toBe(0);
});

it("keeps the transcript after the lock screen interrupts Play", async () => {
  const { handlers } = mockMediaSession();
  const { media } = await mount();
  act(() => media.metadata());
  const audio = playerMocks.state.audio!;
  vi.mocked(audio.play).mockRejectedValueOnce(
    new DOMException("Interrupted", "AbortError"),
  );
  act(() => {
    handlers.get("play")!({ action: "play" });
    handlers.get("pause")!({ action: "pause" });
  });
  await flush();
  expect(audio.pause).toHaveBeenCalled();
  expect(screen.getByText("hola")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Play" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Retry audio" })).toBeNull();
});
