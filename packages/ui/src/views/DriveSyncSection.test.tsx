// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { DriveError, type DriveFile } from "../lib/drive";

const m = vi.hoisted(() => ({
  list: vi.fn(),
  desktop: false,
  restore: vi.fn(),
  saved: vi.fn(),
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
  daemonApi: {
    get hasBaseUrl() {
      return m.desktop;
    },
  },
  drive: { listSaviFiles: () => m.list(), clearToken: vi.fn() },
}));
vi.mock("../lib/audioSyncSettings", () => ({
  useAudioSync: () => ({ enabled: true, vaultPath: "QA", vaultFolderId: "qa" }),
  useAudioSyncLoaded: () => true,
  useAudioSyncLoadFailed: () => false,
  updateAudioSync: (...args: unknown[]) => m.update(...args),
}));
vi.mock("../lib/driveSyncStatus", () => ({ useDriveSyncStatus: () => ({}) }));
vi.mock("../lib/restoreFromDrive", () => ({
  restoreEpisodeFromDrive: m.restore,
}));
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
  m.desktop = false;
  m.restore.mockReset();
  m.list.mockResolvedValue(files);
  m.saved.mockResolvedValue([]);
  m.download.mockResolvedValue(undefined);
  m.verify.mockResolvedValue(true);
  m.disconnect.mockResolvedValue(undefined);
  m.update.mockResolvedValue(undefined);
  configureEpisodeDownloads({
    list: m.saved,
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
  await openPrompt();
}
async function openPrompt() {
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

it("disconnects after a successfully checked empty library", async () => {
  m.list.mockResolvedValue([]);
  m.desktop = true;
  await open();
  await screen.findByText("No synced episodes to download.", {
    exact: false,
  });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Disconnect" }));
  });

  expect(m.disconnect).toHaveBeenCalledOnce();
  expect(m.restore).not.toHaveBeenCalled();
});

it("keeps Drive connected when the daemon refuses a restore", async () => {
  m.list.mockResolvedValue(
    (["audio", "sidecar"] as const).map((kind) => ({
      id: kind,
      name: kind,
      appProperties: {
        saviV: "1",
        saviType: kind,
        saviCaptureId: "capture",
        saviEpisodeId: "Show/Episode",
        saviLang: "ja",
      },
    })),
  );
  m.restore.mockRejectedValue(
    new Error("restore would replace a local take store"),
  );
  m.desktop = true;
  await open();
  fireEvent.click(
    await screen.findByRole("button", { name: "Download & disconnect" }),
  );
  await screen.findByRole("alert");
  expect(m.restore).toHaveBeenCalledOnce();
  expect(m.disconnect).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(
    screen.queryByRole("button", { name: "Disconnect anyway" }),
  ).toBeNull();
});

it("cancels a pending check and ignores its late result", async () => {
  let finish!: (files: DriveFile[]) => void;
  m.list
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    )
    .mockRejectedValueOnce(new DriveError(503, "Drive unavailable"));
  render(<DriveSyncSection openExternal={vi.fn()} />);

  await openPrompt();
  await screen.findByText("Checking your synced library…");
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  await openPrompt();
  await screen.findByRole("button", { name: "Retry" });
  await act(async () => {
    finish([]);
  });

  expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Disconnect" })).toBeNull();
  expect(m.disconnect).not.toHaveBeenCalled();
});

it("counts only saved recordings on this Drive", async () => {
  m.saved.mockResolvedValue([{ captureId: "other" }, { captureId: "one" }]);
  await open();
  await screen.findByText("1 of 1 saved");
  await screen.findByText("All recordings saved here");
  expect(m.disconnect).not.toHaveBeenCalled();
  fireEvent.click(
    await screen.findByRole("button", { name: "Verify & disconnect" }),
  );
  await waitFor(() => expect(m.verify).toHaveBeenCalledOnce());
});
it("keeps the remote inventory when local storage is unavailable", async () => {
  m.saved.mockRejectedValue(Error("Storage unavailable"));
  await open();
  await screen.findByText("1 synced recording");
  expect(screen.queryByText(/online only/)).toBeNull();
  expect(m.disconnect).not.toHaveBeenCalled();
});

it(
  "prevents an empty recording " + "path from resolving to Drive root",
  async () => {
    render(<DriveSyncSection openExternal={() => {}} />);
    fireEvent.click(
      await screen.findByRole("button", { name: /Recording folder/ }),
    );
    const path = screen.getByLabelText("Folder name");
    const save = await screen.findByRole("button", { name: "Save folder" });
    fireEvent.change(path, { target: { value: "Soak/Lessons" } });
    expect((save as HTMLButtonElement).disabled).toBe(false);
    fireEvent.change(path, { target: { value: "/./../" } });
    expect((save as HTMLButtonElement).disabled).toBe(true);
  },
);
