import {
  PlaybackPositions,
  type PositionStore,
  type RemotePositions,
  type StoredPosition,
} from "./playbackPosition";

class MemoryStorage implements PositionStore {
  private map = new Map<string, string>();
  get length() {
    return this.map.size;
  }
  key(i: number) {
    return Array.from(this.map.keys())[i] ?? null;
  }
  getItem(key: string): string | null {
    return this.map.has(key) ? (this.map.get(key) as string) : null;
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
  has(key: string): boolean {
    return this.map.has(key);
  }
}

class FakeRemote implements RemotePositions {
  rows = new Map<string, StoredPosition>();
  puts: { key: string; row: StoredPosition; keepalive: boolean }[] = [];
  getDelayMs = 0;
  failGet = false;
  failPut = false;
  async get(key: string): Promise<StoredPosition | null> {
    if (this.getDelayMs)
      await new Promise((r) => setTimeout(r, this.getDelayMs));
    if (this.failGet) throw new Error("offline");
    return this.rows.get(key) ?? null;
  }
  async put(
    key: string,
    row: StoredPosition,
    opts: { keepalive: boolean },
  ): Promise<unknown> {
    this.puts.push({ key, row, keepalive: opts.keepalive });
    if (this.failPut) throw new Error("offline");
    this.rows.set(key, row);
    return row;
  }
}

/** A controllable clock. */
function clock(start = 1_000_000) {
  let t = start;
  return { now: () => t, advance: (ms: number) => (t += ms) };
}

/** Deterministic stand-in for SHA-256, so fakes can be keyed readably. */
const fakeHash = async (k: string) => `h(${k})`;
const flushPromises = () => new Promise((r) => setTimeout(r, 0));

function cloudStore(remote: FakeRemote, c = clock()) {
  return new PlaybackPositions(new MemoryStorage(), {
    remote,
    now: c.now,
    hash: fakeHash,
  });
}

export {
  MemoryStorage,
  clock,
  FakeRemote,
  fakeHash,
  flushPromises,
  cloudStore,
};
