import { afterEach, expect, it, vi } from "vitest";
import { configureLibraryCache, loadDriveLibrary } from "./driveLibrary";
import { DriveError } from "./drive";
afterEach(() => configureLibraryCache(null));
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
