import { Directory, Encoding, Filesystem } from "@capacitor/filesystem";
import { Preferences } from "@capacitor/preferences";
import { storeReadingCopy } from "@ui/lib/readingRepository";
import type {
  CachedReading,
  EpisodeReadingStorage,
  ReadingCache,
} from "@ui/lib/readingRepository";
import type { ReadingDocument } from "@ui/lib/reading";

type ProgressCopy = Omit<CachedReading, "record"> & {
  record: Omit<CachedReading["record"], "document">;
};
const files = { directory: Directory.Data, encoding: Encoding.UTF8 };

/** Episode IDs are content hashes. Store their text once and checkpoint the
 * much smaller position/bookmarks separately on subsequent saves. */
export class NativeEpisodeReadingStorage implements EpisodeReadingStorage {
  private accounts = new Map<string, Promise<string>>();
  private ready = new Map<string, Promise<void>>();
  private documents = new Set<string>();

  private account(scope: string) {
    let result = this.accounts.get(scope);
    if (!result) {
      result = crypto.subtle
        .digest("SHA-256", new TextEncoder().encode(scope))
        .then((bytes) =>
          Array.from(new Uint8Array(bytes), (n) =>
            n.toString(16).padStart(2, "0"),
          ).join(""),
        );
      this.accounts.set(scope, result);
    }
    return result;
  }

  async save(scope: string, book: CachedReading) {
    const { document, ...record } = book.record;
    if (!document.source) return;
    const account = await this.account(scope);
    const path = this.path(account, document.id);
    if (!this.documents.has(path)) {
      const partial = path + ".partial";
      await Filesystem.writeFile({
        ...files,
        path: partial,
        recursive: true,
        data: JSON.stringify(document),
      });
      await Filesystem.rename({
        directory: Directory.Data,
        from: partial,
        to: path,
      });
      this.documents.add(path);
    }
    const copy: ProgressCopy = {
      roaming: book.roaming,
      pending: book.pending,
      lastAttempt: book.lastAttempt,
      record,
    };
    await Preferences.set({
      key: `reading-episode:${account}:${document.id}`,
      value: JSON.stringify(copy),
    });
  }

  private path(account: string, id: string) {
    if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id))
      throw Error("Invalid episode book ID.");
    return `reading-episodes/${account}/${id}.json`;
  }

  restore(scope: string, cache: ReadingCache) {
    let result = this.ready.get(scope);
    if (!result) {
      result = this.restoreAccount(scope, cache).catch((error) => {
        this.ready.delete(scope);
        throw error;
      });
      this.ready.set(scope, result);
    }
    return result;
  }

  private async restoreAccount(scope: string, cache: ReadingCache) {
    const account = await this.account(scope);
    const nativePrefix = `reading-episode:${account}:`;
    const prefix = `account:${scope}:book:`;
    const localKeys = new Set(
      cache.keys
        ? await cache.keys(prefix)
        : (await cache.all<CachedReading>(prefix)).map(
            (row) => prefix + row.record.document.id,
          ),
    );
    const { keys } = await Preferences.keys();
    for (const key of keys.filter((key) => key.startsWith(nativePrefix))) {
      const id = key.slice(nativePrefix.length);
      const path = this.path(account, id);
      const localKey = prefix + id;
      const { value } = await Preferences.get({ key });
      if (!value) continue;
      const copy: ProgressCopy = JSON.parse(value);
      const local = localKeys.delete(localKey)
        ? await cache.get<CachedReading>(localKey)
        : undefined;
      if (local) {
        this.documents.add(path);
        if (
          local.record.version > copy.record.version ||
          (local.record.version === copy.record.version &&
            local.record.updatedAtMs > copy.record.updatedAtMs)
        ) {
          await this.save(scope, local);
          continue;
        }
        // The native write commits first. Recover interrupted IndexedDB saves.
        const current: CachedReading = {
          ...copy,
          record: { ...copy.record, document: local.record.document },
        };
        if (
          local.pending !== copy.pending ||
          JSON.stringify(local.roaming) !== JSON.stringify(copy.roaming) ||
          local.record.version !== copy.record.version ||
          local.record.updatedAtMs !== copy.record.updatedAtMs ||
          JSON.stringify(local.record.progress) !==
            JSON.stringify(copy.record.progress) ||
          JSON.stringify(local.lastAttempt) !== JSON.stringify(copy.lastAttempt)
        )
          await storeReadingCopy(cache, scope, current);
      } else {
        const { data } = await Filesystem.readFile({ ...files, path });
        const document: ReadingDocument = JSON.parse(String(data));
        if (document.id !== id || !document.source)
          throw Error("Could not restore the saved episode.");
        await storeReadingCopy(cache, scope, {
          ...copy,
          record: { ...copy.record, document },
        });
        this.documents.add(path);
      }
    }
    // Existing installations may already have offline books in WebView storage.
    for (const key of localKeys) {
      const row = await cache.get<CachedReading>(key);
      if (row?.record.document.source) await this.save(scope, row);
    }
  }

  async remove(scope: string, id: string) {
    const account = await this.account(scope);
    const path = this.path(account, id);
    await Preferences.remove({ key: `reading-episode:${account}:${id}` });
    this.documents.delete(path);
    await Filesystem.deleteFile({ directory: Directory.Data, path }).catch(
      () => {},
    );
  }
}
