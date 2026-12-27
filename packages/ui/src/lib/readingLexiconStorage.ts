import manifest from "../assets/reading-dictionary/manifest.json";

export async function storage<T = void>(
  mode: IDBTransactionMode,
  action: (store: IDBObjectStore) => IDBRequest<T> | void,
): Promise<T | undefined> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("savi-public-reading-dictionary", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("packs");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return new Promise((resolve, reject) => {
    const tx = db.transaction("packs", mode);
    let request: IDBRequest<T> | void;
    try {
      request = action(tx.objectStore("packs"));
    } catch (error) {
      tx.abort();
      db.close();
      reject(error);
      return;
    }
    tx.oncomplete = () => {
      db.close();
      resolve(request?.result);
    };
    tx.onerror = tx.onabort = () => {
      db.close();
      reject(
        Error("Device storage is unavailable. Free some space and retry."),
      );
    };
  });
}

// Read only the key. Looking up a word should never decode or download a
// dictionary just to discover that this device has no installed pack.
export async function hasReadingLexicon() {
  return !!(await storage("readonly", (store) => store.count(manifest.sha256)));
}
