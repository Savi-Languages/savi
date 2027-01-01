// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import BackgroundListening from "./BackgroundListening";
import type { SpeechModelClient, SpeechModelInfo } from "./BackgroundModel";

afterEach(cleanup);

function snapshot(state: SpeechModelInfo["state"]): SpeechModelInfo {
  return { state, bytes: 487601967, freeBytes: 1258291200 };
}

const setup = (model?: SpeechModelClient, enabled = false) => {
  const change = vi.fn();
  const control = { model, enabled, busy: false, error: "", change };
  const renderControl = (on: boolean) => (
    <BackgroundListening control={{ ...control, enabled: on }} count={0}>
      <div>Saved apps</div>
    </BackgroundListening>
  );
  const ui = render(renderControl(enabled));
  return {
    change,
    setEnabled: (on: boolean) => ui.rerender(renderControl(on)),
  };
};
const listen = () => screen.getByRole("switch") as HTMLInputElement;
const install = "Download Whisper Small";
const remove = "Remove model";

it("retains the existing switch without a desktop model client", () => {
  const { change } = setup();
  fireEvent.click(listen());
  expect(change).toHaveBeenCalledWith(true);
  expect(screen.queryByText(install)).toBeNull();
});

it("requires a separate action to start listening", async () => {
  const client = vi
    .fn<SpeechModelClient>()
    .mockResolvedValueOnce(snapshot("missing"))
    .mockResolvedValueOnce(snapshot("installed"));
  const { change } = setup(client);
  expect(listen().disabled).toBe(true);
  const button = await screen.findByText(install);
  expect(client.mock.calls).toEqual([["status"]]);
  for (const text of ["466 MiB", "MIT", "1,200 MiB", "852 MB", "Hugging Face"])
    expect(document.body.textContent).toContain(text);
  fireEvent.click(button);
  await screen.findByText(remove);
  expect(client.mock.calls).toEqual([["status"], ["install"]]);
  expect(change).not.toHaveBeenCalled();
  fireEvent.click(listen());
  expect(change).toHaveBeenCalledWith(true);
});

it.each([
  ["unsupported", "unsupported"],
  ["noSpace", "Free up"],
  ["unknownSpace", "check free space"],
  ["missingCustom", "configured file"],
  ["invalid", "couldn’t verify"],
  ["restart", "Restart Soak"],
] as const)("keeps ordinary study available for %s", async (state, label) => {
  const client = vi.fn<SpeechModelClient>().mockResolvedValue(snapshot(state));
  setup(client);
  await waitFor(() => expect(document.body.textContent).toContain(label));
  expect(document.body.textContent).toContain("Search and review");
  expect(listen().disabled).toBe(true);
  expect(screen.queryByText(install)).toBeNull();
  expect(screen.queryByText(remove)).toBeNull();
  expect(client.mock.calls).toEqual([["status"]]);
});

it("keeps an existing custom file outside model management", async () => {
  setup(async () => snapshot("external"));
  await waitFor(() => expect(listen().disabled).toBe(false));
  expect(screen.queryByText(remove)).toBeNull();
  expect(screen.queryByText(install)).toBeNull();
});

it("allows stopping even if the model status failed", async () => {
  const { change } = setup(async () => {
    throw Error("private");
  }, true);
  await screen.findByText("Check again");
  expect(document.body.textContent).not.toContain("private");
  fireEvent.click(listen());
  expect(change).toHaveBeenCalledWith(false);
});

it("requires listening off and confirmation before removing", async () => {
  const client = vi
    .fn<SpeechModelClient>()
    .mockResolvedValueOnce(snapshot("installed"))
    .mockResolvedValueOnce(snapshot("restart"));
  const { setEnabled } = setup(client, true);
  await waitFor(() => expect(document.body.textContent).toContain("Turn off"));
  expect(screen.queryByText(remove)).toBeNull();
  setEnabled(false);
  fireEvent.click(await screen.findByText(remove));
  fireEvent.click(screen.getByText("Keep model"));
  expect(client.mock.calls).toEqual([["status"]]);
  fireEvent.click(screen.getByText(remove));
  fireEvent.click(screen.getByText("Confirm removal"));
  await waitFor(() =>
    expect(document.body.textContent).toContain("Restart Soak"),
  );
  expect(client.mock.calls).toEqual([["status"], ["remove"]]);
  expect(listen().disabled).toBe(true);
});

it("does not re-enable after the cancellation response wins", async () => {
  let finish!: (status: SpeechModelInfo) => void;
  const client = vi
    .fn<SpeechModelClient>()
    .mockResolvedValueOnce(snapshot("missing"))
    .mockImplementationOnce(
      () =>
        new Promise((r) => {
          finish = r;
        }),
    )
    .mockResolvedValueOnce(snapshot("missing"));
  const { change } = setup(client);
  fireEvent.click(await screen.findByText(install));
  fireEvent.click(await screen.findByText("Cancel download"));
  await screen.findByText(install);
  await act(async () => finish(snapshot("installed")));
  expect(listen().disabled).toBe(true);
  expect(change).not.toHaveBeenCalled();
  expect(client.mock.calls).toEqual([["status"], ["install"], ["cancel"]]);
});

it("offers manual retry after interruption", async () => {
  const client = vi
    .fn<SpeechModelClient>()
    .mockResolvedValueOnce(snapshot("missing"))
    .mockRejectedValueOnce(Error("sensitive detail"))
    .mockResolvedValueOnce(snapshot("missing"));
  setup(client);
  fireEvent.click(await screen.findByText(install));
  await screen.findByText("Check again");
  expect(document.body.textContent).not.toContain("sensitive detail");
  fireEvent.click(screen.getByText("Check again"));
  await screen.findByText(install);
  expect(client.mock.calls).toEqual([["status"], ["install"], ["status"]]);
});
