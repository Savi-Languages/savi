import { accountScope, guardAccount } from "./accountSubject";
import { api, daemonApi, drive } from "./instances";
import { loadDriveLibrary } from "./driveLibrary";
import { getLibraryRevision } from "./libraryRevision";

// Share catalog metadata only. Tokens, file contents, and mutations never
// enter this cache. A capture, download, or deletion changes the revision.
function recent<T>(read: () => Promise<T>) {
  let last: { key: string; expires: number; value: Promise<T> } | undefined;
  return () => {
    const key = JSON.stringify([
      api.baseUrl,
      accountScope(api.token),
      daemonApi.baseUrl,
      getLibraryRevision(),
    ]);
    if (last?.key === key && last.expires > Date.now()) return last.value;
    const check = guardAccount(api);
    const value = read()
      .then((result) => {
        check();
        return result;
      })
      .catch((error) => {
        if (last?.value === value) last = undefined;
        throw error;
      });
    last = { key, expires: Date.now() + 20_000, value };
    return value;
  };
}

export const computerLibrary = recent(() => daemonApi.getEpisodes());
export const driveLibrary = recent(() => loadDriveLibrary(drive));
