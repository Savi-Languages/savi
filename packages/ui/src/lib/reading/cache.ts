export interface ReadingCache {
  has?(key: string): Promise<boolean>;
  keys?(prefix: string): Promise<string[]>;
  get<T>(key: string): Promise<T | undefined>;
  put<T>(key: string, value: T): Promise<void>;
  /** Commit a document and its lookup entry together when supported. */
  putMany?(entries: ReadonlyArray<readonly [string, unknown]>): Promise<void>;
  delete?(key: string): Promise<void>;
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
  async putMany(entries: ReadonlyArray<readonly [string, unknown]>) {
    const db = await this.db();
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction("cache", "readwrite");
        tx.oncomplete = () => resolve();
        tx.onabort = tx.onerror = () =>
          reject(
            Error(
              "Could not save reading on this device. Check available storage.",
            ),
          );
        try {
          const store = tx.objectStore("cache");
          for (const [key, value] of entries) store.put(value, key);
        } catch (error) {
          tx.abort();
          reject(error);
        }
      });
    } finally {
      db.close();
    }
  }
  async delete(key: string): Promise<void> {
    const db = await this.db();
    return new Promise((resolve, reject) => {
      const tx = db.transaction("cache", "readwrite");
      tx.objectStore("cache").delete(key);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onabort = tx.onerror = () => {
        db.close();
        reject(Error("Could not remove reading from this device."));
      };
    });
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
