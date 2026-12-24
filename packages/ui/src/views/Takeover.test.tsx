import { resolveAudioUrl } from "../lib/audioSource";
import { PlaybackHandoff } from "../lib/playbackHandoff";
import { useState } from "react";
// @vitest-environment jsdom
import {
  act, cleanup, fireEvent, render, screen,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { positions } from "../lib/instances";
import PlayerView from "./PlayerView";

vi.mock("./TargetWordsPanel", () => ({ default: () => null }));
vi.mock("../lib/instances", () => ({
  positions: { load: () => null, save: vi.fn() },
  daemonApi: {
    getAnnotated: async () => ({ lines: [] }),
    audioUrl: () => "/daemon.mp3",
  },
}));
vi.mock("../lib/useEngagementClock", () => ({
  useEngagementClock: () => ({ sample: vi.fn() }),
}));
vi.mock("../lib/usePoster", () => ({ usePoster: () => null }));
vi.mock("../lib/appLang", () => ({ useAppLang: () => "en" }));
vi.mock("../lib/audioSource", () => ({
  resolveAudioUrl: vi.fn(async () => ({ url: "/synthetic.mp3" })),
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

beforeEach(() => {
  // jsdom does not implement scrolling.
  HTMLElement.prototype.scrollIntoView = vi.fn();
});

afterEach(() => {
  Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it("navigates from the preview seek position before takeover", async () => {
  const request = vi.fn();
  render(<PlayerView {...props} preview onPlayRequest={request} />);
  await screen.findByText("Line 1");
  const seek = screen.getByLabelText("Seek") as HTMLInputElement;
  fireEvent.change(seek, { target: { value: "10000" } });
  fireEvent.click(screen.getByLabelText("Next line"));
  fireEvent.click(screen.getByLabelText("Next line"));
  expect(seek.value).toBe("30000");
  fireEvent.click(screen.getByLabelText("Previous line"));
  fireEvent.keyDown(window, { key: "ArrowLeft" });
  expect(seek.value).toBe("10000");
  fireEvent.keyDown(window, { key: "ArrowRight" });
  expect(seek.value).toBe("20000");
  expect(request).not.toHaveBeenCalled();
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
  expect(await screen.findByText("Tap Play to switch episodes")).toBeTruthy();
  expect(request).not.toHaveBeenCalled();
});

it("keeps the transcript visible on interrupted play", async () => {
  const view = render(<PlayerView {...props} />);
  await screen.findByText("Line 1");
  const audio = view.container.querySelector("audio")!;
  audio.play = vi.fn().mockRejectedValue(
    new DOMException("pause", "AbortError"),
  );
  await act(async () => { fireEvent.click(screen.getByLabelText("Play")); });
  expect(audio.play).toHaveBeenCalledOnce();
  expect(screen.queryByText("Line 1")).toBeTruthy();
  expect(screen.queryByText(/Couldn't load/)).toBeNull();
});

it("keeps the owner until a gesture starts Drive audio", async () => {
  const start = vi.fn();
  const view = render(
    <PlayerView {...props} preview onPlayRequest={start} />
  );
  await screen.findByText("Line 1");
  const audio = view.container.querySelector("audio")!;
  expect(audio.getAttribute("src")).toBeNull();
  await act(async () => { fireEvent.click(screen.getByLabelText("Play")); });
  expect(start).not.toHaveBeenCalled();
  expect(audio.getAttribute("src")).toBe("/synthetic.mp3");
  Object.defineProperty(audio, "duration", { value: 40 });
  Object.defineProperty(audio, "readyState", { value: 1 });
  Object.defineProperty(audio, "paused", { value: false });
  audio.pause = vi.fn();
  let gesture = false;
  audio.play = vi.fn(async () => {
    expect(gesture).toBe(true);
  });
  fireEvent.loadedMetadata(audio);
  expect(audio.play).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText("Seek"), {
    target: { value: "12000" },
  });
  await act(async () => {
    gesture = true;
    fireEvent.click(screen.getByLabelText("Play"));
    gesture = false;
  });
  expect(audio.play).toHaveBeenCalledOnce();
  expect(audio.currentTime).toBe(12);
  expect(start).toHaveBeenCalledWith(12000);
});

const candidate = { ...props.episode, id: "b", source: "daemon" as const };

function Pair({ covered = false, review = false } = {}) {
  const [handoff] = useState(() => new PlaybackHandoff());
  const [promoted, promote] = useState(false);
  const player = promoted ? (
    <PlayerView key="b" {...props} episode={candidate} handoff={handoff} />
  ) : (
    <PlayerView
      key="a" {...props} handoff={handoff} minimized reviewActive={review}
    />
  );
  const preview = !promoted && !review && (
    <PlayerView
      key="b" {...props} episode={candidate} handoff={handoff} preview
      covered={covered} onPlayRequest={() => promote(true)}
    />
  );
  return <div>{player}{preview}</div>;
}

async function pair() {
  const view = render(<Pair />);
  await screen.findByText("Line 1");
  const [old, next] = view.container.querySelectorAll("audio");
  Object.defineProperty(old, "paused", { value: false });
  Object.defineProperty(next, "paused", { value: false });
  Object.defineProperty(next, "duration", { value: 40 });
  old.pause = vi.fn();
  next.pause = vi.fn();
  const press = () =>
    fireEvent.click(view.container.querySelector(".play-btn")!);
  return { view, old, next, press };
}

it("promotes the local element after gesture playback", async () => {
  const { view, old, next, press } = await pair();
  expect(next.getAttribute("src")).toBeNull();
  fireEvent.change(screen.getByLabelText("Seek"), {
    target: { value: "12000" },
  });
  next.play = vi.fn(async () => {
    expect(old.pause).toHaveBeenCalled();
    expect(next.getAttribute("src")).toBe("/daemon.mp3");
  });
  await act(async () => {
    press();
    expect(next.play).toHaveBeenCalledOnce();
    fireEvent.loadedMetadata(next);
  });
  expect(view.container.querySelector("audio")).toBe(next);
  expect(old.isConnected).toBe(false);
  expect(next.currentTime).toBe(12);
  expect(next.pause).not.toHaveBeenCalled();
  expect(next.play).toHaveBeenCalledOnce();
});

it("retains the previous player after a policy rejection", async () => {
  const { old, next, press } = await pair();
  next.play = vi.fn().mockRejectedValue(
    new DOMException("", "NotAllowedError"),
  );
  await act(async () => { press(); });
  expect(old.isConnected).toBe(true);
  expect(screen.getByText("Tap Play to start this episode.")).toBeTruthy();
  expect(screen.queryByText(/Couldn't load/)).toBeNull();
});

it.each(["Review", "Synthesis", "cancel", "lock screen", "resume owner"])(
  "ignores a late play completion after %s interrupts the switch",
  async (route) => {
    let pause!: () => void;
    let play!: () => void;
    const mediaSession = {
      setActionHandler(action: string, handler: (() => void) | null) {
        if (action === "pause" && handler) pause = handler;
        if (action === "play" && handler) play = handler;
      },
    };
    vi.stubGlobal("MediaMetadata", class {});
    vi.stubGlobal("navigator", { mediaSession });
    const { view, old, next, press } = await pair();
    let finish!: () => void;
    next.play = vi.fn(() => new Promise<void>(resolve => {
      finish = resolve;
    }));
    press();
    if (route === "lock screen") act(() => pause());
    else if (route === "resume owner") {
      old.play = vi.fn(async () => {});
      act(() => play());
      expect(old.play).toHaveBeenCalledOnce();
    } else if (route === "cancel") press();
    else view.rerender(
      <Pair covered={route === "Synthesis"} review={route === "Review"} />,
    );
    await act(async () => { finish(); });
    expect(next.pause).toHaveBeenCalled();
    expect(old.isConnected).toBe(true);
    expect(screen.getByLabelText("Open the player")).toBeTruthy();
  },
);

it("uses the last seek while waiting for metadata", async () => {
  const { view, next, press } = await pair();
  next.play = vi.fn(async () => {});
  await act(async () => {
    press();
    fireEvent.change(screen.getByLabelText("Seek"), {
      target: { value: "20000" },
    });
    fireEvent.loadedMetadata(next);
  });
  expect(next.currentTime).toBe(20);
  expect(view.container.querySelector("audio")).toBe(next);
});

it("aborts a loading preview and revokes a late Drive URL once", async () => {
  const handoff = new PlaybackHandoff();
  let signal: AbortSignal | undefined;
  let resolve!: (source: { url: string; revoke(): void }) => void;
  vi.mocked(resolveAudioUrl).mockImplementationOnce((_, token) => {
    signal = token;
    return new Promise(done => { resolve = done; });
  });
  const revoke = vi.fn();
  const view = render(<PlayerView {...props} preview handoff={handoff} />);
  await screen.findByText("Line 1");
  fireEvent.click(screen.getByLabelText("Play"));
  const audio = view.container.querySelector("audio")!;
  expect(signal?.aborted).toBe(false);
  act(() => handoff.cancel());
  expect(signal?.aborted).toBe(true);
  await act(async () => { resolve({ url: "blob:test", revoke }); });
  expect(revoke).toHaveBeenCalledOnce();
  expect(audio.getAttribute("src")).toBeNull();
});

it("does not clear a media diagnostic on an interrupted request", async () => {
  const view = render(<PlayerView {...props} />);
  await screen.findByText("Line 1");
  const audio = view.container.querySelector("audio")!;
  audio.play = vi.fn().mockRejectedValue(
    new DOMException("", "AbortError"),
  );
  await act(async () => {
    fireEvent.click(screen.getByLabelText("Play"));
    Object.defineProperty(audio, "error", { value: { code: 3 } });
    fireEvent.error(audio);
  });
  expect(screen.getByRole("status").textContent).toContain("decode error");
});

it("cannot start a recap and an episode together", () => {
  const handoff = new PlaybackHandoff();
  const media = () => {
    const audio = document.createElement("audio");
    Object.defineProperty(audio, "paused", { value: false });
    audio.pause = vi.fn();
    return audio;
  };
  handoff.owner = media();
  handoff.recap = media();
  handoff.playRecap();
  expect(handoff.owner.pause).toHaveBeenCalledOnce();
  handoff.playEpisode();
  expect(handoff.recap.pause).toHaveBeenCalledOnce();
});
