export interface ReadingCache {
  has?(key: string): Promise<boolean>;
  keys?(prefix: string): Promise<string[]>;
  get<T>(key: string): Promise<T | undefined>;
  put<T>(key: string, value: T): Promise<void>;
  /** Commit a document and its lookup entry together when supported. */
  putMany?(entries: ReadonlyArray<readonly [string, unknown]>): Promise<void>;
  delete?(key: string): Promise<void>;
  deleteMany?(keys: readonly string[]): Promise<void>;
  all<T>(prefix: string): Promise<T[]>;
  scan?<T>(prefix: string, visit: (value: T) => void): Promise<void>;
}
export class IndexedReadingCache implements ReadingCache {
  private async db(): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open("savi-reading-cache", 1);
      req.onupgradeneeded = () => req.result.createObjectStore("cache");
      req.onsuccess = () => resolve(req.result);
      req.onerror = () =>
        reject(
          Error("Reading storage unavailable. Check device storage and retry."),
        );
    });
  }
  private async matchingKeys(query: IDBValidKey | IDBKeyRange) {
    const db = await this.db();
    try {
      return await new Promise<string[]>((resolve, reject) => {
        const tx = db.transaction("cache");
        const req = tx.objectStore("cache").getAllKeys(query);
        tx.oncomplete = () => resolve(req.result.map(String));
        tx.onabort = tx.onerror = () =>
          reject(
            Error("Audio availability could not be checked on this device."),
          );
      });
    } finally {
      db.close();
    }
  }
  async has(key: string): Promise<boolean> {
    return (await this.matchingKeys(key)).length > 0;
  }
  keys(prefix: string): Promise<string[]> {
    return this.matchingKeys(IDBKeyRange.bound(prefix, prefix + "\uffff"));
  }
  async get<T>(key: string): Promise<T | undefined> {
    const db = await this.db();
    return new Promise((resolve, reject) => {
      const tx = db.transaction("cache");
      const req = tx.objectStore("cache").get(key);
      tx.oncomplete = () => {
        db.close();
        resolve(req.result);
      };
      tx.onabort = tx.onerror = () => {
        db.close();
        reject(Error("Could not read from this device. Try again."));
      };
    });
  }
  put<T>(key: string, value: T): Promise<void> {
    return this.putMany([[key, value]]);
  }
  /** Fail instead of replacing a value saved concurrently in another tab. */
  add<T>(key: string, value: T, active = () => true): Promise<void> {
    return this.write((store) => {
      if (!active()) throw Error("Save cancelled.");
      store.add(value, key);
    }, "Could not add this item to device storage.");
  }
  /** The check and deletion share a transaction across all open windows. */
  async takeIf<T>(
    key: string,
    matches: (value: T) => boolean,
  ): Promise<T | undefined> {
    let value: T | undefined;
    await this.write((store) => {
      const request = store.get(key);
      request.onsuccess = () => {
        if (request.result !== undefined && matches(request.result)) {
          value = request.result;
          store.delete(key);
        }
      };
    }, "Could not open the item from device storage.");
    return value;
  }
  putMany(entries: ReadonlyArray<readonly [string, unknown]>) {
    return this.write((store) => {
      for (const [key, value] of entries) store.put(value, key);
    }, "Could not save reading on this device. Check available storage.");
  }
  delete(key: string): Promise<void> {
    return this.deleteMany([key]);
  }
  deleteMany(keys: readonly string[]): Promise<void> {
    return this.write((store) => {
      for (const key of keys) store.delete(key);
    }, "Could not remove reading from this device.");
  }
  private async write(
    apply: (store: IDBObjectStore) => void,
    message: string,
  ): Promise<void> {
    const db = await this.db();
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction("cache", "readwrite");
        tx.oncomplete = () => resolve();
        tx.onabort = tx.onerror = () => reject(Error(message));
        try {
          apply(tx.objectStore("cache"));
        } catch (error) {
          tx.abort();
          reject(error);
        }
      });
    } finally {
      db.close();
    }
  }
  async all<T>(prefix: string): Promise<T[]> {
    const rows: T[] = [];
    await this.scan<T>(prefix, (row) => rows.push(row));
    return rows;
  }
  async scan<T>(prefix: string, visit: (value: T) => void): Promise<void> {
    const db = await this.db();
    return new Promise((resolve, reject) => {
      const tx = db.transaction("cache");
      const req = tx
        .objectStore("cache")
        .openCursor(IDBKeyRange.bound(prefix, prefix + "\uffff"));
      req.onsuccess = () => {
        const c = req.result;
        if (c) {
          visit(c.value);
          c.continue();
        }
      };
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onabort = tx.onerror = () => {
        db.close();
        reject(Error("Could not open your reading library. Try again."));
      };
    });
  }
}
