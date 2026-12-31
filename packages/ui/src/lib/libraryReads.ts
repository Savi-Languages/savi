import { accountScope, guardAccount } from "./accountSubject";
import { api, daemonApi, drive } from "./instances";
import { loadDriveCatalog } from "./driveLibrary";
import { getLibraryRevision } from "./libraryRevision";

// Share catalog metadata only. Tokens, file contents, and mutations never
// enter this cache. A capture, download, or deletion changes the revision.
function recent<T>(read: () => Promise<T>, reusable?: (value: T) => boolean) {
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
        if (last?.value === value && reusable && !reusable(result))
          last = undefined;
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
export const driveCatalog = recent(
  () => loadDriveCatalog(drive),
  (result) => !result.cached,
);
export const driveLibrary = async () => (await driveCatalog()).episodes;
