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
vi.mock("../lib/selfAudio", () => ({ holdSelfAudio: () => () => {} }));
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
  expect(fetch).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.resetAllMocks();
});
it("releases permission arriving after Skip without starting another attempt", async () => {
  let grant!: (v: typeof stream) => void;
  request.mockImplementationOnce(
    () =>
      new Promise((r) => {
        grant = r;
      }),
  );
  render(<LocalReply pause={vi.fn()} />);
  click("Record reply");
  click("Skip speaking");
  await act(async () => grant(stream));
  expect(release).toHaveBeenCalledOnce();
  expect(screen.queryByText("Stop recording")).toBeNull();
});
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
it("leaves skip available after denial and releases a live mic on unmount", async () => {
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
