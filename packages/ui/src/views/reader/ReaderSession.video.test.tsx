// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { ReaderSession } from "./ReaderSession";
import { configureYouTubePreview } from "../../lib/youTubePreview";
import { emptyReadingProgress, type ReadingRecord } from "../../lib/reading";
import { ReadingRepository } from "../../lib/readingRepository";
import { Cache, doc } from "../../lib/readingRepository.testFixtures";

const local = vi.hoisted(() => ({
  audio: "",
  create: vi.fn(() => "blob:video"),
  revoke: vi.fn(),
  replace: vi.fn(),
}));
vi.mock("./useReaderAudio", () => ({
  useReaderAudio: () => ({
    url: local.audio,
    status: local.audio ? "" : "Add the audiobook on this device to listen.",
    replace: local.replace,
  }),
}));
vi.mock("../../lib/vocabularyEvidence", () => ({
  usePassageContact: vi.fn(),
}));
vi.mock("../../lib/studyProgress", async (original) => ({
  ...(await original<typeof import("../../lib/studyProgress")>()),
  useWarmStudyProgress: vi.fn(),
}));

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn());
  vi.stubGlobal(
    "URL",
    class extends URL {
      static createObjectURL = local.create;
      static revokeObjectURL = local.revoke;
    },
  );
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
});
afterEach(() => {
  cleanup();
  configureYouTubePreview(false);
  local.audio = "";
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const lines = [0, 3000].map((startMs) => ({
  text: "雨。",
  startMs,
  endMs: startMs + 2000,
}));
function open(timed = true, drive = false) {
  const initial: ReadingRecord = {
    document: timed ? { ...doc, sentences: lines } : doc,
    progress: {
      ...emptyReadingProgress(),
      sentence: 1,
      audioMs: 1200,
      audioFileId: drive ? "drive" : null,
    },
    version: 0,
    updatedAtMs: 1,
  };
  const repository = new ReadingRepository("qa-video", new Cache());
  const save = vi.spyOn(repository, "save").mockResolvedValue({
    record: initial,
    pending: false,
  });
  vi.spyOn(repository, "sync").mockResolvedValue({
    record: initial,
    pending: false,
  });
  const back = vi.fn();
  const view = render(
    <ReaderSession initial={initial} repository={repository} onBack={back} />,
  );
  return { ...view, save, back, initial };
}
it("never offers outside players on an unconfigured host", () => {
  open();
  expect(screen.queryByText("YouTube preview")).toBeNull();
});

it("requests consent for the selected occurrence and stops on close", () => {
  configureYouTubePreview(true);
  const { container, save } = open();
  const openPlayer = () => fireEvent.click(screen.getByText("YouTube preview"));
  openPlayer();
  expect(screen.getByRole("dialog")).toHaveProperty(
    "textContent",
    expect.stringContaining("00:03"),
  );
  const input = screen.getByLabelText("Public YouTube link");
  const allow = screen.getByText("Allow this video once");
  fireEvent.change(input, {
    target: { value: "https://example.test/private" },
  });
  expect(allow).toHaveProperty("disabled", true);
  expect(screen.queryByText("Open in browser")).toBeNull();
  fireEvent.change(input, {
    target: { value: "https://youtu.be/Example_Q-A" },
  });
  expect(container.querySelector("iframe")).toBeNull();
  fireEvent.click(allow);
  const frame = screen.getByTitle("YouTube video") as HTMLIFrameElement;
  expect(frame.src).toBe(
    "https://www.youtube-nocookie.com/embed/Example_Q-A?playsinline=1&start=3",
  );
  expect(frame.getAttribute("sandbox")).toBe("allow-scripts allow-same-origin");
  expect(frame.getAttribute("referrerpolicy")).toBe("strict-origin");
  const handoff = screen.getByText("Open in browser");
  expect(handoff.getAttribute("href")).toBe(
    "https://www.youtube.com/watch?v=Example_Q-A&t=3s",
  );
  expect(handoff.getAttribute("rel")).toBe("noopener noreferrer");
  fireEvent.click(screen.getByText("Turn off and close"));
  expect(container.querySelector("iframe")).toBeNull();
  expect(save).not.toHaveBeenCalled();
  openPlayer();
  expect(screen.getByLabelText("Public YouTube link")).toHaveProperty(
    "value",
    "",
  );
  expect(container.querySelector("iframe")).toBeNull();
});

it("removes the player before local playback or page hide", async () => {
  configureYouTubePreview(true);
  const { container } = open();
  fireEvent.click(screen.getByText("YouTube preview"));
  fireEvent.change(screen.getByLabelText("Public YouTube link"), {
    target: { value: "https://youtu.be/Example_Q-A" },
  });
  fireEvent.click(screen.getByText("Allow this video once"));
  expect(container.querySelector("iframe")).toBeTruthy();
  fireEvent(window, new Event("pagehide"));
  expect(container.querySelector("iframe")).toBeNull();
  choose();
  await screen.findByLabelText("Local video");
  expect(screen.queryByText("YouTube preview")).toBeNull();
  expect(local.create).toHaveBeenCalledOnce();
});

it("offers a session video for timed text alongside Choose audio", () => {
  open();
  expect(screen.getByLabelText("Choose audio")).toBeTruthy();
  expect(screen.getByLabelText("Choose video")).toBeTruthy();
  expect(local.create).not.toHaveBeenCalled();
});
it("keeps ordinary untimed reading available without video", () => {
  open(false);
  expect(screen.getByLabelText("Choose audio")).toBeTruthy();
  expect(screen.queryByLabelText("Choose video")).toBeNull();
});
it("never replaces a linked audiobook with a video", () => {
  open(true, true);
  expect(screen.queryByLabelText("Choose video")).toBeNull();
});
it("retains the existing playback element for an audiobook", () => {
  local.audio = "blob:audio";
  const { container } = open();
  expect(container.querySelector("audio")?.src).toBe(local.audio);
  expect(container.querySelector("video")).toBeNull();
  expect(screen.queryByLabelText("Choose video")).toBeNull();
});

function choose(bytes: number[] = [0, 0, 0, 16, 102, 116, 121, 112]) {
  const file = new File(
    [new Uint8Array([...bytes, 0, 0, 0, 0, 0, 0, 0, 0])],
    "private.mp4",
    { type: "video/mp4" },
  );
  fireEvent.change(screen.getByLabelText("Choose video"), {
    target: { files: [file] },
  });
}
function metadata(video: HTMLVideoElement, duration = 6, width = 160) {
  Object.defineProperties(video, {
    videoWidth: { value: width },
    duration: { value: duration },
    readyState: { value: 4 },
    seekable: { value: { length: 1, start: () => 0, end: () => duration } },
  });
  fireEvent.loadedMetadata(video);
  fireEvent.canPlay(video);
}
it("uses the selected cue and keeps the audiobook clock intact", async () => {
  const { save, container, back, initial } = open();
  choose();
  const video = (await screen.findByLabelText(
    "Local video",
  )) as HTMLVideoElement;
  expect(video.src).toBe("blob:video");
  expect(video.playsInline).toBe(true);
  expect(container.querySelector("audio")).toBeNull();
  metadata(video);
  await waitFor(() => expect(video.currentTime).toBe(3));
  expect(video.play).not.toHaveBeenCalled();
  fireEvent.seeked(video);
  const slider = screen.getByLabelText("Video position");
  fireEvent.change(slider, { target: { value: "900" } });
  expect(video.currentTime).toBe(0.9);
  fireEvent.seeked(video);
  fireEvent.click(screen.getByLabelText("Back to reading library"));
  await waitFor(() => expect(back).toHaveBeenCalledOnce());
  expect(local.revoke).toHaveBeenCalledWith("blob:video");
  expect(video.getAttribute("src")).toBeNull();
  expect(local.replace).not.toHaveBeenCalled();
  expect(save).toHaveBeenCalled();
  for (const [, update] of save.mock.calls) {
    const progress =
      typeof update === "function" ? update(initial.progress) : update;
    expect(progress.audioMs).toBe(initial.progress.audioMs);
    expect(JSON.stringify(progress)).not.toMatch(/private|blob:/);
  }
  expect(fetch).not.toHaveBeenCalled();
});

it.each(["close", "unmount", "leave"])(
  "releases an inline WebM on %s",
  async (end) => {
    const { unmount } = open();
    choose([26, 69, 223, 163]);
    const video = await screen.findByLabelText("Local video");
    expect(local.create).toHaveBeenCalledWith(
      expect.objectContaining({ type: "video/webm" }),
    );
    if (end === "close") fireEvent.click(screen.getByText("Close video"));
    else if (end === "leave") fireEvent(window, new Event("pagehide"));
    else unmount();
    expect(screen.queryByLabelText("Local video")).toBeNull();
    expect(vi.mocked(HTMLMediaElement.prototype.pause).mock.contexts).toContain(
      video,
    );
    expect(local.revoke).toHaveBeenCalledOnce();
    if (end !== "unmount")
      expect(screen.getByLabelText("Choose audio")).toBeTruthy();
  },
);

it("rejects a disguised playlist before creating a media URL", async () => {
  open();
  choose([35, 69, 88, 84, 77, 51, 85]);
  await screen.findByText(/Choose a playable MP4/);
  expect(local.create).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
});

it("rejects a video ending halfway through the last cue", async () => {
  open();
  choose();
  const video = await screen.findByLabelText("Local video");
  metadata(video as HTMLVideoElement, 4);
  expect(screen.queryByLabelText("Local video")).toBeNull();
  expect(screen.getByText(/matching file/)).toBeTruthy();
  expect(local.revoke).toHaveBeenCalledOnce();
});

it("clears the video's system playback position on close", async () => {
  const session = {
    setActionHandler: vi.fn(),
    setPositionState: vi.fn(),
  };
  vi.stubGlobal("MediaMetadata", class {});
  Object.defineProperty(navigator, "mediaSession", {
    configurable: true,
    value: session,
  });
  try {
    open();
    choose();
    const video = await screen.findByLabelText("Local video");
    metadata(video as HTMLVideoElement);
    await waitFor(() =>
      expect(session.setPositionState).toHaveBeenCalledWith(
        expect.objectContaining({ duration: 6 }),
      ),
    );
    fireEvent.click(screen.getByText("Close video"));
    expect(session.setPositionState).toHaveBeenLastCalledWith();
  } finally {
    Reflect.deleteProperty(navigator, "mediaSession");
  }
});

it("cancels an unfinished file selection on leaving", () => {
  const read = vi
    .spyOn(FileReader.prototype, "readAsArrayBuffer")
    .mockImplementation(() => {});
  const abort = vi.spyOn(FileReader.prototype, "abort");
  const { unmount } = open();
  choose();
  expect(read).toHaveBeenCalledOnce();
  const pending = read.mock.contexts[0] as FileReader;
  unmount();
  expect(abort).toHaveBeenCalledOnce();
  pending.dispatchEvent(new Event("load"));
  expect(local.create).not.toHaveBeenCalled();
});

it.each(["audio only", "short", "decoder error"])(
  "preserves the transcript after %s",
  async (kind) => {
    open();
    choose();
    const video = await screen.findByLabelText("Local video");
    if (kind === "decoder error") fireEvent.error(video);
    else
      metadata(
        video as HTMLVideoElement,
        kind === "short" ? 3 : 6,
        kind === "audio only" ? 0 : 160,
      );
    expect(screen.getByLabelText("Open passage 2")).toBeTruthy();
    expect(screen.getByLabelText("Choose video")).toBeTruthy();
    expect(local.revoke).toHaveBeenCalledOnce();
    expect(local.replace).not.toHaveBeenCalled();
  },
);
