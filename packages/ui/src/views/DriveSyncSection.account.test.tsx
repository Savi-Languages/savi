// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import DriveSyncSection from "./DriveSyncSection";

const calls = vi.hoisted(() => ({
  token: "dev:test",
  confirmDrive: vi.fn(),
  disconnectDrive: vi.fn(),
  clearToken: vi.fn(),
  update: vi.fn(),
  getDriveStatus: vi.fn(),
}));
vi.mock("../lib/instances", () => ({
  api: calls,
  daemonApi: { hasBaseUrl: false },
  drive: { clearToken: calls.clearToken },
}));
vi.mock("../lib/audioSyncSettings", () => ({
  updateAudioSync: calls.update,
  useAudioSync: () => ({ enabled: false, vaultPath: "Drive" }),
  useAudioSyncLoaded: () => true,
  useAudioSyncLoadFailed: () => false,
}));
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

it.each(["Yes, connect", "Not my account"])(
  "drops a late %s result after leaving the account",
  async (label) => {
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => (finish = resolve));
    calls.getDriveStatus.mockResolvedValue({ pendingConfirmation: true });
    const action =
      label === "Yes, connect" ? calls.confirmDrive : calls.disconnectDrive;
    action.mockReturnValueOnce(pending);
    const view = render(<DriveSyncSection openExternal={vi.fn()} />);
    fireEvent.click(await screen.findByText(label));
    expect(action).toHaveBeenCalledTimes(1);
    view.unmount();
    await act(async () => finish());
    expect(calls.clearToken).not.toHaveBeenCalled();
    expect(calls.update).not.toHaveBeenCalled();
    expect(calls.getDriveStatus).toHaveBeenCalledTimes(1);
  },
);

it("uses the connected account for the Drive switch", async () => {
  calls.getDriveStatus.mockResolvedValue({ connected: true });
  const openExternal = vi.fn();
  render(<DriveSyncSection openExternal={openExternal} />);
  const toggle = await screen.findByRole("switch", {
    name: "Sync audio to Google Drive",
  });
  expect(calls.update).not.toHaveBeenCalled();
  await act(async () => {
    fireEvent.click(toggle);
  });
  expect(calls.update).toHaveBeenCalledWith(calls, { enabled: true });
  expect(openExternal).not.toHaveBeenCalled();
});
