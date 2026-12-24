import { expect, it, vi } from "vitest";
import { deleteLibraryEpisode } from "./deleteLibraryEpisode";
import type { LibraryEpisode } from "./driveLibrary";
const ep = {
  id: "episode",
  source: "drive",
  drive: {
    captureId: "capture",
    audioFileId: "audio",
    sidecarFileId: "sidecar",
  },
} as LibraryEpisode;
function deps() {
  return {
    daemon: { deleteEpisode: vi.fn() },
    drive: { trashFile: vi.fn() },
    downloads: { remove: vi.fn() },
    check: vi.fn(),
  };
}
it(
  "removes the saved copy and index only " +
    "after its Drive files are trashed",
  async () => {
    const d = deps(),
      order: string[] = [];
    d.drive.trashFile.mockImplementation(async (id: string) => {
      order.push(id);
    });
    d.downloads.remove.mockImplementation(async () => {
      order.push("local");
    });
    await deleteLibraryEpisode(ep, ep.drive, d);
    expect(order).toEqual(["audio", "sidecar", "local"]);
    expect(d.daemon.deleteEpisode).not.toHaveBeenCalled();
  },
);
it(
  "keeps the native copy available " + "when Drive deletion is incomplete",
  async () => {
    const d = deps();
    d.drive.trashFile.mockRejectedValue(Error("Disconnected"));
    await expect(deleteLibraryEpisode(ep, ep.drive, d)).rejects.toThrow(/kept/);
    expect(d.downloads.remove).not.toHaveBeenCalled();
  },
);
it(
  "reports native storage failure " + "rather than falsely removing the row",
  async () => {
    const d = deps();
    d.downloads.remove.mockRejectedValue(Error("Disk unavailable"));
    await expect(deleteLibraryEpisode(ep, ep.drive, d)).rejects.toThrow(
      "Disk unavailable",
    );
  },
);
it(
  "retains desktop local-first ordering to prevent its uploader restoring " +
    "the deleted cloud files",
  async () => {
    const d = deps(),
      order: string[] = [];
    d.daemon.deleteEpisode.mockImplementation(async () => {
      order.push("daemon");
    });
    d.drive.trashFile.mockImplementation(async (id: string) => {
      order.push(id);
    });
    await deleteLibraryEpisode({ ...ep, source: "daemon" }, ep.drive, d);
    expect(order).toEqual(["daemon", "audio", "sidecar"]);
    expect(d.downloads.remove).not.toHaveBeenCalled();
  },
);
it(
  "never removes another account files " + "after an in-flight cloud operation",
  async () => {
    const d = deps();
    let changed = false;
    d.check.mockImplementation(() => {
      if (changed) throw Error("Account changed");
    });
    d.drive.trashFile.mockImplementation(async () => {
      changed = true;
    });
    await expect(deleteLibraryEpisode(ep, ep.drive, d)).rejects.toThrow();
    expect(d.drive.trashFile).toHaveBeenCalledTimes(1);
    expect(d.downloads.remove).not.toHaveBeenCalled();
  },
);
