// @vitest-environment jsdom
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { LibraryEpisode } from "../lib/driveLibrary";
import PlayerView from "./PlayerView";

vi.mock("../lib/audioSource", () => ({
  resolveAudioUrl: () => new Promise(() => {}),
  resolveSidecar: () => new Promise(() => {}),
}));
vi.mock("../lib/instances", () => ({
  daemonApi: { hasBaseUrl: false },
  positions: { load: () => 0, save: vi.fn() },
}));
vi.mock("../lib/useEngagementClock", () => ({
  useEngagementClock: () => ({ sample: vi.fn() }),
}));
vi.mock("../lib/usePoster", () => ({ usePoster: () => null }));

const descriptor = Object.getOwnPropertyDescriptor(navigator, "mediaSession");
afterEach(() => {
  cleanup();
  if (descriptor) {
    Object.defineProperty(navigator, "mediaSession", descriptor);
  } else {
    Reflect.deleteProperty(navigator, "mediaSession");
  }
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const props = {
  episode: {
    id: "show/episode", source: "drive", title: "Episode", show: "Letters",
  } as LibraryEpisode,
  minimized: true,
  onBack: vi.fn(),
  onSynthesis: vi.fn(),
};

function setup() {
  const handlers = new Map<string, () => void>();
  vi.stubGlobal("MediaMetadata", class {
    constructor(init: MediaMetadataInit) { Object.assign(this, init); }
  });
  const session = {
    metadata: null as MediaMetadata | null,
    playbackState: "none" as MediaSessionPlaybackState,
    setActionHandler(name: string, fn: (() => void) | null) {
      if (fn) handlers.set(name, fn);
      else handlers.delete(name);
    },
  };
  Object.defineProperty(navigator, "mediaSession", {
    configurable: true, value: session,
  });
  const view = render(<PlayerView {...props} />);
  const audio = view.container.querySelector("audio")!;
  audio.play = vi.fn(async () => {});
  audio.pause = vi.fn();
  return { view, session, handlers, audio };
}

it("blocks queued remote play during Review and restores it on exit", () => {
  const { view, handlers, audio } = setup();
  const queued = handlers.get("play")!;
  view.rerender(<PlayerView {...props} reviewActive />);
  queued();
  handlers.get("play")!();
  expect(audio.play).not.toHaveBeenCalled();
  view.rerender(<PlayerView {...props} />);
  handlers.get("play")!();
  expect(audio.play).toHaveBeenCalledTimes(1);
});

it("pauses a delayed play event when Review is open", () => {
  const { view, audio } = setup();
  view.rerender(<PlayerView {...props} reviewActive />);
  Object.defineProperty(audio, "paused", { value: false });
  fireEvent.play(audio);
  expect(audio.pause).toHaveBeenCalledTimes(1);
});

it("clears the player's own lock-screen controls on dismissal", () => {
  const { view, session, handlers } = setup();
  expect(session.metadata).toMatchObject({
    title: "Episode", artist: "Letters",
  });
  session.playbackState = "playing";
  view.unmount();
  expect(session.metadata).toBeNull();
  expect(handlers.size).toBe(0);
  expect(session.playbackState).toBe("none");
});

it("leaves a replacement session and its controls alone", () => {
  const { view, session, handlers, audio } = setup();
  const stale = handlers.get("play")!;
  const replacement = new MediaMetadata({ title: "Other" });
  const play = vi.fn();
  session.metadata = replacement;
  session.playbackState = "playing";
  session.setActionHandler("play", play);
  stale();
  expect(audio.play).not.toHaveBeenCalled();
  view.unmount();
  expect(session.metadata).toBe(replacement);
  expect(session.playbackState).toBe("playing");
  expect(handlers.get("play")).toBe(play);
});
