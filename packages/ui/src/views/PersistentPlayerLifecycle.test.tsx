// @vitest-environment jsdom
import { playExclusively } from "../lib/nowPlaying";
import { fireEvent, render } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import PlayerView from "./PlayerView";
import type { LibraryEpisode } from "../lib/driveLibrary";

const mocks = vi.hoisted(() => ({
  save: vi.fn(),
  clock: vi.fn(),
}));
vi.mock("../lib/audioSource", () => ({
  resolveAudioUrl: () => new Promise(() => {}),
  resolveSidecar: () => new Promise(() => {}),
}));
vi.mock("../lib/instances", () => ({
  daemonApi: { hasBaseUrl: false },
  positions: { load: () => 42000, save: mocks.save },
}));
vi.mock("../lib/useEngagementClock", () => ({
  useEngagementClock: (options: unknown) => {
    mocks.clock(options);
    return { sample: vi.fn() };
  },
}));

const props = {
  episode: { id: "a", title: "A", source: "drive" } as LibraryEpisode,
  onSynthesis: vi.fn(),
  onBack: vi.fn(),
  minimized: true,
};

it("preserves resume before metadata and saves on replacement", () => {
  const view = render(<PlayerView {...props} />);
  const audio = view.container.querySelector("audio")!;
  audio.pause = vi.fn();
  fireEvent.click(view.getByLabelText("Close the player"));
  expect(mocks.save).not.toHaveBeenCalled();
  Object.defineProperty(audio, "duration", { value: 120 });
  Object.defineProperty(audio, "readyState", { value: 1 });
  fireEvent.loadedMetadata(audio);
  expect(audio.currentTime).toBe(42);
  audio.currentTime = 51;
  vi.mocked(audio.pause).mockClear();
  view.unmount();
  expect(audio.pause).toHaveBeenCalled();
  expect(mocks.save).toHaveBeenCalledWith("a", 51000);
});

it("blocks retained media callbacks during Review", () => {
  let play!: () => void;
  Object.defineProperty(navigator, "mediaSession", {
    configurable: true,
    value: { setActionHandler(name: string, fn: () => void) {
      if (name === "play" && fn) play = fn;
    } },
  });
  vi.stubGlobal("MediaMetadata", class {});
  const view = render(<PlayerView {...props} />);
  const audio = view.container.querySelector("audio")!;
  audio.play = vi.fn(async () => {});
  audio.pause = vi.fn();
  const retained = play;
  view.rerender(<PlayerView {...props} reviewActive />);
  retained();
  play();
  expect(audio.play).not.toHaveBeenCalled();
  view.unmount();
  expect(navigator.mediaSession.metadata).toBeNull();
  expect(navigator.mediaSession.playbackState).toBe("none");
  Reflect.deleteProperty(navigator, "mediaSession");
  vi.unstubAllGlobals();
});

it("ignores paused browsing after minimization", () => {
  const view = render(<PlayerView {...props} />);
  const audio = view.container.querySelector("audio")!;
  audio.pause = vi.fn();
  Object.defineProperty(audio, "played", { value: { length: 1 } });
  expect(mocks.clock.mock.lastCall![0].everPlayed()).toBe(false);
  view.unmount();
});

it("allows only one take or episode to play", () => {
  const view = render(<PlayerView {...props} />);
  const player = view.container.querySelector("audio")!;
  const preview = document.createElement("audio");
  preview.dataset.relisten = "";
  view.container.append(preview);
  for (const audio of [player, preview]) {
    Object.defineProperty(audio, "paused", { value: false });
    audio.pause = vi.fn();
  }
  playExclusively(preview);
  expect(player.pause).toHaveBeenCalledOnce();
  fireEvent.play(player);
  expect(preview.pause).toHaveBeenCalledOnce();
  view.unmount();
});
