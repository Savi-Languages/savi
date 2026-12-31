import { afterEach, expect, it, vi } from "vitest";
import {
  configureLibraryCache,
  loadDriveCatalog,
  loadDriveLibrary,
} from "./driveLibrary";
import { DriveError } from "./drive";
afterEach(() => configureLibraryCache(null));
it("keeps live Drive data when the device cache is full", async () => {
  const read = vi.fn().mockResolvedValue([{ captureId: "old" }]);
  const write = vi.fn().mockRejectedValue(new Error("ENOSPC"));
  configureLibraryCache({ scope: () => "alice", read, write });
  const listing = await loadDriveCatalog({
    listSaviFiles: async () =>
      (["audio", "sidecar"] as const).map((kind) => ({
        id: kind,
        name: kind,
        appProperties: {
          saviV: "1",
          saviCaptureId: "fresh",
          saviEpisodeId: "Show/new",
          saviType: kind,
        },
      })),
  });
  expect(write).toHaveBeenCalledOnce();
  expect(read).not.toHaveBeenCalled();
  expect(listing.cached).toBe(false);
  expect(listing.episodes.map((ep) => ep.captureId)).toEqual(["fresh"]);
});

it.each(["read", "write"])(
  "does not return a previous profile during cache %s",
  async (operation) => {
    let owner = "alice";
    configureLibraryCache({
      scope: () => owner,
      read: async () => {
        owner = "bob";
        return [{ captureId: "alice" }] as Awaited<
          ReturnType<typeof loadDriveLibrary>
        >;
      },
      write: async () => {
        owner = "bob";
      },
    });
    const request = loadDriveCatalog({
      listSaviFiles: async () => {
        if (operation === "read") throw Error("offline");
        return [];
      },
    });
    await expect(request).rejects.toThrow("Account changed");
  },
);
it(
  "uses only current-account offline listings, " + "never auth-error fallback",
  async () => {
    const read = vi.fn().mockResolvedValue([{ captureId: "alice-recording" }]);
    configureLibraryCache({ scope: () => "alice", read, write: vi.fn() });
    expect(
      await loadDriveLibrary({
        listSaviFiles: vi.fn().mockRejectedValue(Error("offline")),
      }),
    ).toHaveLength(1);
    for (const status of [401, 403])
      await expect(
        loadDriveLibrary({
          listSaviFiles: vi
            .fn()
            .mockRejectedValue(new DriveError(status, "denied")),
        }),
      ).rejects.toThrow("denied");
    expect(read).toHaveBeenCalledTimes(1);
  },
);
it("rejects a listing that finishes after an account switch", async () => {
  let owner = "alice",
    finish!: (value: never[]) => void;
  const write = vi.fn();
  configureLibraryCache({ scope: () => owner, read: vi.fn(), write });
  const request = loadDriveLibrary({
    listSaviFiles: () => new Promise((resolve) => (finish = resolve)),
  });
  owner = "bob";
  finish([]);
  await expect(request).rejects.toThrow("Account changed");
  expect(write).not.toHaveBeenCalled();
});
