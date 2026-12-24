// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
const m = vi.hoisted(() => ({
  list: vi.fn(),
  download: vi.fn(),
  verify: vi.fn(),
  disconnect: vi.fn(),
  update: vi.fn(),
  owner: "dev:qa",
}));
vi.mock("../lib/instances", () => ({
  api: {
    get token() {
      return m.owner;
    },
    getDriveStatus: async () => ({
      connected: true,
      googleEmail: "qa@example.test",
    }),
    disconnectDrive: () => m.disconnect(),
  },
  daemonApi: { hasBaseUrl: false },
  drive: { listSaviFiles: () => m.list(), clearToken: vi.fn() },
}));
vi.mock("../lib/audioSyncSettings", () => ({
  useAudioSync: () => ({ enabled: true, vaultPath: "QA", vaultFolderId: "qa" }),
  useAudioSyncLoaded: () => true,
  useAudioSyncLoadFailed: () => false,
  updateAudioSync: (...args: unknown[]) => m.update(...args),
}));
vi.mock("../lib/driveSyncStatus", () => ({ useDriveSyncStatus: () => ({}) }));
import { configureEpisodeDownloads } from "../lib/episodeDownloads";
import DriveSyncSection from "./DriveSyncSection";
const files = ["audio", "sidecar"].map((kind) => ({
  id: kind,
  md5Checksum: "a".repeat(32),
  appProperties: { saviCaptureId: "one", saviEpisodeId: "one", saviType: kind },
}));
beforeEach(() => {
  vi.clearAllMocks();
  m.owner = "dev:qa";
  m.list.mockResolvedValue(files);
  m.download.mockResolvedValue(undefined);
  m.verify.mockResolvedValue(true);
  m.disconnect.mockResolvedValue(undefined);
  m.update.mockResolvedValue(undefined);
  configureEpisodeDownloads({
    list: async () => [],
    has: async () => true,
    verify: m.verify,
    download: m.download,
    remove: vi.fn(),
  });
});
afterEach(() => {
  cleanup();
  configureEpisodeDownloads(null);
});
async function open() {
  render(<DriveSyncSection openExternal={() => {}} />);
  fireEvent.click(
    await screen.findByRole("button", { name: "Disconnect Google Drive" }),
  );
}
it(
  "offers native download and " + "disconnect only after verification",
  async () => {
    await open();
    fireEvent.click(
      await screen.findByRole("button", { name: "Download & disconnect" }),
    );
    await screen.findByText(/Saved 1 recording/);
    expect(m.download).toHaveBeenCalledOnce();
    expect(m.verify).toHaveBeenCalledOnce();
    expect(m.disconnect).toHaveBeenCalledOnce();
  },
);
it("never calls disconnect if a native download fails", async () => {
  m.download.mockRejectedValue(Error("Disk full"));
  await open();
  fireEvent.click(
    await screen.findByRole("button", { name: "Download & disconnect" }),
  );
  expect((await screen.findByRole("alert")).textContent).toContain("Disk full");
  expect(m.disconnect).not.toHaveBeenCalled();
  expect(m.update).not.toHaveBeenCalled();
});
it("does not turn a failed inventory into an empty library", async () => {
  m.list.mockRejectedValue(Error("Offline"));
  await open();
  await screen.findByRole("button", { name: "Retry" });
  expect(screen.queryByText(/No synced episodes/)).toBeNull();
  expect(
    screen.queryByRole("button", { name: "Download & disconnect" }),
  ).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(m.disconnect).not.toHaveBeenCalled();
});
it(
  "does not disconnect a new account " + "when an old download finishes",
  async () => {
    m.download.mockImplementation(async () => {
      m.owner = "dev:other";
    });
    await open();
    fireEvent.click(
      await screen.findByRole("button", { name: "Download & disconnect" }),
    );
    await waitFor(() =>
      expect(screen.getByText(/Account changed/)).toBeTruthy(),
    );
    expect(m.disconnect).not.toHaveBeenCalled();
  },
);
