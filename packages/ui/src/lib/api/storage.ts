export interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

class MemoryKeyValueStore implements KeyValueStore {
  private map = new Map<string, string>();
  getItem(key: string): string | null {
    return this.map.has(key) ? (this.map.get(key) as string) : null;
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
}

export function defaultStorage(): KeyValueStore {
  try {
    if (typeof localStorage !== "undefined") return localStorage;
  } catch {
    // Some WebKit privacy modes throw on localStorage access.
  }
  return new MemoryKeyValueStore();
}

export function defaultOriginFallback(): string {
  return typeof window !== "undefined"
    ? window.location.origin
    : "http://localhost";
}

export interface ApiClientOptions {
  fetchFn?: typeof fetch;
  storage?: KeyValueStore;
  defaultOrigin?: string;
  /** Namespace for the persisted baseUrl/token keys (default `"savi."`). Give
   *  every additional instance its own prefix (e.g. `"savi.daemon."`) so two
   *  clients never share — and clobber — each other's stored config. */
  storagePrefix?: string;
}
