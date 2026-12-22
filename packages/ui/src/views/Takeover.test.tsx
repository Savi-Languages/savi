// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { positions } from "../lib/instances";
import PlayerView from "./PlayerView";

vi.mock("./TargetWordsPanel", () => ({ default: () => null }));
vi.mock("../lib/instances", () => ({
  positions: { load: () => null, save: vi.fn() },
}));
vi.mock("../lib/useEngagementClock", () => ({
  useEngagementClock: () => ({ sample: vi.fn() }),
}));
vi.mock("../lib/usePoster", () => ({ usePoster: () => null }));
vi.mock("../lib/appLang", () => ({ useAppLang: () => "en" }));
vi.mock("../lib/audioSource", () => ({
  resolveAudioUrl: async () => ({ url: "/synthetic.mp3" }),
  resolveSidecar: async () => ({
    lines: [0, 10000, 20000, 30000].map((startMs, index) => ({
      index,
      startMs,
      endMs: startMs + 9000,
      text: "Line " + index,
    })),
  }),
}));

const props = {
  episode: {
    id: "a",
    source: "drive" as const,
    title: "Example",
    durationMs: 40000,
    lang: "en",
    lineCount: 4,
    takeCount: 1,
  },
  onBack: vi.fn(),
  onSynthesis: vi.fn(),
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it("cancels delayed autoplay when Review interrupts takeover", async () => {
  const player = (reviewActive: boolean) => (
    <PlayerView {...props} autoplay reviewActive={reviewActive} />
  );
  const view = render(player(false));
  await screen.findByText("Line 1");
  const audio = view.container.querySelector("audio")!;
  Object.defineProperty(audio, "duration", { value: 40 });
  audio.play = vi.fn(async () => {});
  view.rerender(player(true));
  fireEvent.loadedMetadata(audio);
  view.rerender(player(false));
  fireEvent.loadedMetadata(audio);
  expect(audio.play).not.toHaveBeenCalled();
  fireEvent.click(screen.getByLabelText("Play"));
  expect(audio.play).toHaveBeenCalledOnce();
});

it("navigates from the preview seek position before takeover", async () => {
  const request = vi.fn();
  render(<PlayerView {...props} preview onPlayRequest={request} />);
  await screen.findByText("Line 1");
  for (const el of document.querySelectorAll("*")) {
    el.scrollIntoView = vi.fn();
  }
  const seek = screen.getByLabelText("Seek") as HTMLInputElement;
  fireEvent.change(seek, { target: { value: "10000" } });
  fireEvent.click(screen.getByLabelText("Next line"));
  fireEvent.click(screen.getByLabelText("Next line"));
  expect(seek.value).toBe("30000");
  fireEvent.click(screen.getByLabelText("Previous line"));
  fireEvent.click(screen.getByLabelText("Play"));
  expect(request).toHaveBeenCalledWith(20000);
});

it("saves the outgoing owner between periodic saves", async () => {
  const view = render(<PlayerView key="a" {...props} />);
  await screen.findByText("Line 1");
  const audio = view.container.querySelector("audio")!;
  Object.defineProperty(audio, "readyState", { value: 1 });
  audio.currentTime = 13.25;
  view.rerender(
    <PlayerView key="b" {...props} episode={{ ...props.episode, id: "b" }} />
  );
  expect(positions.save).toHaveBeenCalledWith("a", 13250);
});

it("starts once at the preview offset", async () => {
  const view = render(<PlayerView {...props} autoplay startMs={12000} />);
  await screen.findByText("Line 1");
  const audio = view.container.querySelector("audio")!;
  Object.defineProperty(audio, "duration", { value: 40 });
  audio.play = vi.fn(async () => {});
  fireEvent.loadedMetadata(audio);
  expect(audio.currentTime).toBe(12);
  audio.currentTime = 15;
  fireEvent.loadedMetadata(audio);
  expect(audio.play).toHaveBeenCalledOnce();
  expect(audio.currentTime).toBe(15);
});

it("cancels pending takeover on MediaSession pause", async () => {
  let pause!: () => void;
  const mediaSession = {
    setActionHandler(action: string, handler: (() => void) | null) {
      if (action === "pause" && handler) pause = handler;
    },
  };
  vi.stubGlobal("MediaMetadata", class {});
  vi.stubGlobal("navigator", { mediaSession });
  const view = render(<PlayerView {...props} autoplay />);
  await screen.findByText("Line 1");
  const audio = view.container.querySelector("audio")!;
  Object.defineProperty(audio, "duration", { value: 40 });
  audio.play = vi.fn(async () => {});
  audio.pause = vi.fn();
  pause();
  expect(audio.pause).toHaveBeenCalledOnce();
  fireEvent.loadedMetadata(audio);
  expect(audio.play).not.toHaveBeenCalled();
});

it("leaves Space on the owner's controls to the focused button", async () => {
  const request = vi.fn();
  render(
    <>
      <PlayerView {...props} minimized />
      <PlayerView
        {...props}
        episode={{ ...props.episode, id: "b" }}
        preview
        onPlayRequest={request}
      />
    </>
  );
  await screen.findByText("Line 1");
  const close = screen.getByLabelText("Close the player");
  close.focus();
  const allowed = fireEvent.keyDown(close, { key: " " });
  expect(request).not.toHaveBeenCalled();
  expect(allowed).toBe(true);
  fireEvent.keyDown(window, { key: " " });
  expect(request).toHaveBeenCalledOnce();
});
