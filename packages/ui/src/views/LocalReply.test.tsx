// @vitest-environment jsdom
import { afterEach, it, vi, expect, beforeEach } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import LocalReply from "./LocalReply";
import { stopSpeaking } from "../lib/speech";
vi.mock("../lib/speech", () => ({ stopSpeaking: vi.fn() }));
const quiet = vi.hoisted(() => vi.fn());
vi.mock("../lib/selfAudio", () => ({ holdSelfAudio: () => quiet }));
const release = vi.fn();
const revoke = vi.fn();
const request = vi.fn();
const stream = { getTracks: () => [{ stop: release }] };
class Recorder {
  state = "inactive";
  mimeType = "audio/webm";
  static isTypeSupported() {
    return true;
  }
  ondataavailable?: (event: { data: Blob }) => void;
  onstop?: () => void;
  start() {
    this.state = "recording";
  }
  stop() {
    this.state = "inactive";
    this.ondataavailable?.({ data: new Blob(["audio"]) });
    this.onstop?.();
  }
}
const click = (name: string) =>
  fireEvent.click(screen.getByRole("button", { name }));
beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn());
  vi.stubGlobal("MediaRecorder", Recorder);
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: request } });
  vi.stubGlobal(
    "URL",
    class extends URL {
      static createObjectURL() {
        return "blob:attempt";
      }
      static revokeObjectURL = revoke;
    },
  );
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  request.mockResolvedValue(stream);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  expect(fetch).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.resetAllMocks();
});
async function replay() {
  const view = render(<LocalReply key="first" pause={vi.fn()} />);
  click("Record reply");
  await screen.findByText("Stop recording");
  click("Stop recording");
  const player = await screen.findByLabelText("Replay your reply");
  fireEvent.play(player);
  return { view, player };
}

function hideTab() {
  vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  fireEvent(document, new Event("visibilitychange"));
}

it("blocks speech only while capturing or hearing the take", async () => {
  const busy = vi.fn();
  render(<LocalReply onAudioBusy={busy} />);
  click("Record reply");
  await screen.findByText("Stop recording");
  expect(busy).toHaveBeenLastCalledWith(true);
  click("Stop recording");
  const player = await screen.findByLabelText("Replay your reply");
  expect(busy).toHaveBeenLastCalledWith(false);
  vi.mocked(stopSpeaking).mockClear();
  fireEvent.play(player);
  expect(stopSpeaking).toHaveBeenCalled();
  expect(busy).toHaveBeenLastCalledWith(true);
  fireEvent.pause(player);
  expect(busy).toHaveBeenLastCalledWith(false);
  fireEvent.play(player);
  fireEvent.ended(player);
  expect(busy).toHaveBeenLastCalledWith(false);
  fireEvent.play(player);
  click("Discard");
  expect(busy).toHaveBeenLastCalledWith(false);
});

it.each(["change scene", "leave", "discard", "hide page", "hide tab"])(
  "stops replay and releases its hold on %s",
  async (reason) => {
    const { view, player } = await replay();
    if (reason === "change scene")
      view.rerender(<LocalReply key="second" pause={vi.fn()} />);
    else if (reason === "leave") view.unmount();
    else if (reason === "hide page") fireEvent(window, new Event("pagehide"));
    else if (reason === "hide tab") hideTab();
    else click("Discard");
    expect(vi.mocked(HTMLMediaElement.prototype.pause).mock.contexts).toContain(
      player,
    );
    expect(quiet).toHaveBeenCalledOnce();
    expect(revoke).toHaveBeenCalledWith("blob:attempt");
    expect(screen.queryByLabelText("Replay your reply")).toBeNull();
  },
);

function withOriginal() {
  const original = document.createElement("audio");
  const pause = vi.spyOn(original, "pause").mockImplementation(() => {});
  const play = vi.spyOn(original, "play").mockResolvedValue(undefined);
  Object.defineProperty(original, "readyState", { value: 1 });
  render(
    <LocalReply
      pause={() => original.pause()}
      original={{
        player: { current: original },
        startMs: 1200,
        endMs: 2400,
      }}
    />,
  );
  return { pause, play, original };
}

it("keeps the original, mic and take mutually exclusive", async () => {
  const { pause, play, original } = withOriginal();
  click("Play original");
  expect(play).toHaveBeenCalledOnce();
  expect(request).not.toHaveBeenCalled();
  expect(original.currentTime).toBe(1.2);
  pause.mockClear();
  click("Record reply");
  await screen.findByText("Stop recording");
  expect(pause).toHaveBeenCalled();
  expect(screen.getByText("Play original").closest("button")?.disabled).toBe(
    true,
  );
  click("Stop recording");
  const take = await screen.findByLabelText("Replay your reply");
  const stopTake = vi.spyOn(take as HTMLAudioElement, "pause");
  fireEvent.play(take);
  stopTake.mockClear();
  click("Play original");
  expect(stopTake).toHaveBeenCalled();
  pause.mockClear();
  fireEvent.play(take);
  expect(pause).toHaveBeenCalled();
  expect(revoke).not.toHaveBeenCalled();
  click("Play original");
  pause.mockClear();
  hideTab();
  expect(pause).toHaveBeenCalled();
  expect(revoke).toHaveBeenCalledWith("blob:attempt");
});

it("retires pending original playback on a scene change", async () => {
  const original = document.createElement("audio");
  const pause = vi.spyOn(original, "pause").mockImplementation(() => {});
  let reject!: () => void;
  vi.spyOn(original, "play").mockReturnValue(
    new Promise((_, no) => {
      reject = () => no(Error("Left scene"));
    }),
  );
  const view = render(
    <LocalReply
      key="a"
      pause={vi.fn()}
      original={{ player: { current: original }, startMs: 50, endMs: 1000 }}
    />,
  );
  click("Play original");
  pause.mockClear();
  view.rerender(<LocalReply key="b" pause={vi.fn()} original={null} />);
  expect(pause).toHaveBeenCalled();
  await act(async () => reject());
  expect(screen.queryByRole("alert")).toBeNull();
  expect(quiet).toHaveBeenCalledOnce();
  expect(screen.getByText(/Original audio unavailable/)).toBeTruthy();
});

it("drops late playback failures after switching to recording", async () => {
  const { play } = withOriginal();
  let reject!: () => void;
  play.mockReturnValueOnce(
    new Promise((_, no) => {
      reject = () => no(Error("Late cancellation"));
    }),
  );
  click("Play original");
  click("Record reply");
  await screen.findByText("Stop recording");
  await act(async () => reject());
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByText("Stop recording")).toBeTruthy();
  expect(quiet).toHaveBeenCalledOnce();
});

it.each([
  [-1, 200],
  [0, 0],
  [300, 40],
  [0, NaN],
  [Infinity, 1],
])(
  "keeps controls usable without valid original timing %s to %s",
  async (startMs, endMs) => {
    const player = { current: document.createElement("audio") };
    render(
      <LocalReply pause={vi.fn()} original={{ player, startMs, endMs }} />,
    );
    expect(screen.queryByText("Play original")).toBeNull();
    expect(screen.getByText(/Original audio unavailable/)).toBeTruthy();
    click("Record reply");
    await screen.findByText("Stop recording");
    expect(request).toHaveBeenCalledOnce();
  },
);

it("keeps the take when the original fails to start", async () => {
  const { play } = withOriginal();
  click("Record reply");
  await screen.findByText("Stop recording");
  click("Stop recording");
  const take = await screen.findByLabelText("Replay your reply");
  play.mockRejectedValueOnce(Error("Offline"));
  click("Play original");
  expect((await screen.findByRole("alert")).textContent).toMatch(/original/);
  expect(screen.getByLabelText("Replay your reply")).toBe(take);
  expect(revoke).not.toHaveBeenCalled();
});

it("recovers when replay fails without a pause event", async () => {
  const { view, player } = await replay();
  fireEvent.error(player);
  expect(quiet).toHaveBeenCalledOnce();
  expect(revoke).toHaveBeenCalledWith("blob:attempt");
  expect(screen.getByRole("alert").textContent).toMatch(/play/i);
  expect(screen.getByText("Record reply")).toBeTruthy();
  view.unmount();
  expect(quiet).toHaveBeenCalledOnce();
});

it("ends a take immediately if the microphone fails", async () => {
  let mic!: Broken;
  class Broken extends Recorder {
    onerror?: () => void;
    start() {
      mic = this;
      super.start();
    }
  }
  vi.stubGlobal("MediaRecorder", Broken);
  render(<LocalReply pause={vi.fn()} />);
  click("Record reply");
  await screen.findByText("Stop recording");
  await act(async () => {
    mic.onerror?.();
    mic.stop();
  });
  expect(release).toHaveBeenCalledOnce();
  expect(screen.queryByText("Recording…")).toBeNull();
  expect(screen.getByRole("alert")).toBeTruthy();
  expect(screen.queryByLabelText("Replay your reply")).toBeNull();
});

it("automatically finishes after 30 seconds", async () => {
  vi.useFakeTimers();
  render(<LocalReply pause={vi.fn()} />);
  await act(async () => {
    click("Record reply");
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(29999);
  });
  expect(release).not.toHaveBeenCalled();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1);
  });
  expect(release).toHaveBeenCalledOnce();
  expect(screen.getByLabelText("Replay your reply")).toBeTruthy();
});

it("closes an old stream without stopping a newer take", async () => {
  let grant!: () => void;
  const stale = vi.fn();
  request.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        grant = () => resolve({ getTracks: () => [{ stop: stale }] });
      }),
  );
  render(<LocalReply pause={vi.fn()} />);
  click("Record reply");
  click("Discard");
  click("Record reply");
  await screen.findByText("Stop recording");
  await act(async () => grant());
  expect(stale).toHaveBeenCalledOnce();
  expect(release).not.toHaveBeenCalled();
  click("Discard");
  expect(release).toHaveBeenCalledOnce();
});

it("discards live capture only when visibility changes to hidden", async () => {
  render(<LocalReply pause={vi.fn()} />);
  click("Record reply");
  await screen.findByText("Stop recording");
  vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  fireEvent(document, new Event("visibilitychange"));
  expect(release).not.toHaveBeenCalled();
  hideTab();
  expect(release).toHaveBeenCalledOnce();
  expect(screen.getByText("Record reply")).toBeTruthy();
  expect(screen.queryByLabelText("Replay your reply")).toBeNull();
});

it.each(["skip", "hide tab"])(
  "releases permission arriving after %s without recording",
  async (reason) => {
    let grant!: (v: typeof stream) => void;
    request.mockImplementationOnce(
      () =>
        new Promise((r) => {
          grant = r;
        }),
    );
    render(<LocalReply pause={vi.fn()} />);
    click("Record reply");
    if (reason === "skip") click("Skip speaking");
    else hideTab();
    await act(async () => grant(stream));
    expect(release).toHaveBeenCalledOnce();
    expect(screen.queryByText("Stop recording")).toBeNull();
  },
);
it("provides replay, retry and discard without uploading", async () => {
  render(<LocalReply pause={vi.fn()} />);
  click("Record reply");
  await screen.findByText("Stop recording");
  click("Stop recording");
  const player = await screen.findByLabelText("Replay your reply");
  expect(player.getAttribute("src")).toBe("blob:attempt");
  expect(release).toHaveBeenCalledOnce();
  click("Try again");
  await screen.findByText("Stop recording");
  expect(revoke).toHaveBeenCalledWith("blob:attempt");
  click("Discard");
  expect(release).toHaveBeenCalledTimes(2);
  expect(screen.queryByLabelText("Replay your reply")).toBeNull();
});
it("allows skip after denial and closes the mic on unmount", async () => {
  request.mockRejectedValueOnce(new DOMException("blocked", "NotAllowedError"));
  const view = render(<LocalReply pause={vi.fn()} />);
  click("Record reply");
  await screen.findByRole("alert");
  click("Skip speaking");
  click("Practice aloud");
  click("Record reply");
  await screen.findByText("Stop recording");
  view.unmount();
  expect(release).toHaveBeenCalledOnce();
});
