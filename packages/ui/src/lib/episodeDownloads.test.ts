import { expect, it, vi } from "vitest";
import { preserveDriveEpisodes, withSavedEpisodes } from "./episodeDownloads";
import { driveLibraryEpisode, type DriveEpisode } from "./driveLibrary";
const a = { captureId: "a", episodeId: "show/a", title: "A" } as DriveEpisode;
const b = { captureId: "b", episodeId: "show/b", title: "B" } as DriveEpisode;
it(
  "keeps the exact downloaded revision " +
    "and deduplicates by capture identity",
  () => {
    expect(withSavedEpisodes([{ ...a, title: "New A" }, b], [a])).toEqual([
      a,
      b,
    ]);
    expect(withSavedEpisodes([], [a])).toEqual([a]);
  },
);
it("waits for every saved copy to verify before disconnecting", async () => {
  const disconnect = vi.fn(),
    download = vi.fn(),
    has = vi.fn().mockResolvedValue(true);
  await preserveDriveEpisodes(
    [a, b],
    { download, has, remove: vi.fn() },
    disconnect,
    () => {},
  );
  expect(download.mock.calls.map((c) => c[0])).toEqual([
    driveLibraryEpisode(a),
    driveLibraryEpisode(b),
  ]);
  expect(has).toHaveBeenCalledTimes(2);
  expect(disconnect).toHaveBeenCalledOnce();
});
it(
  "keeps access after an incomplete " + "download or verification failure",
  async () => {
    for (const failDownload of [true, false]) {
      const disconnect = vi.fn();
      const download = failDownload
        ? vi.fn().mockRejectedValue(Error("disk full"))
        : vi.fn();
      await expect(
        preserveDriveEpisodes(
          [a, b],
          { download, has: async () => false, remove: vi.fn() },
          disconnect,
          () => {},
        ),
      ).rejects.toThrow();
      expect(disconnect).not.toHaveBeenCalled();
    }
  },
);
