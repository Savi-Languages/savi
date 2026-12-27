import { describe, expect, it, vi } from "vitest";
import type { LibraryEpisode } from "./driveLibrary";
import { NowPlayingStore, type NowPlayingStorage } from "./nowPlaying";

class MemoryStorage implements NowPlayingStorage {
  readonly map = new Map<string, string>();
  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
}

const ep = (id: string): LibraryEpisode => ({
  id,
  title: `Episode ${id}`,
  lang: "ja",
  lineCount: 12,
  durationMs: 60_000,
  takeCount: 1,
  source: "daemon",
});

describe("NowPlayingStore", () => {
  it(
    "restores the current audio and its " + "queue after a fresh app process",
    () => {
      const storage = new MemoryStorage();
      new NowPlayingStore(storage).set("account-a", ep("current"), {
        showKey: "show-1",
        episodeQueue: [ep("current"), ep("next")],
        autoPlay: true,
      });

      const restored = new NowPlayingStore(storage).get("account-a");
      expect(restored?.episode.id).toBe("current");
      expect(restored?.showKey).toBe("show-1");
      expect(restored?.episodeQueue?.map((episode) => episode.id)).toEqual([
        "current",
        "next",
      ]);
      // Relaunching shows the player but must never start making sound by
      // itself.
      expect(restored?.autoPlay).toBeUndefined();
    },
  );

  it("keeps current audio isolated per signed-in account", () => {
    const storage = new MemoryStorage();
    const firstRun = new NowPlayingStore(storage);
    firstRun.set("account-a", ep("a"));
    firstRun.set("account-b", ep("b"));

    const restored = new NowPlayingStore(storage);
    expect(restored.get("account-a")?.episode.id).toBe("a");
    expect(restored.get("account-b")?.episode.id).toBe("b");
    restored.clear("account-a");
    expect(new NowPlayingStore(storage).get("account-a")).toBeNull();
    expect(new NowPlayingStore(storage).get("account-b")?.episode.id).toBe("b");
  });

  it(
    "keeps the episode forever until " + "explicit dismissal or replacement",
    () => {
      const storage = new MemoryStorage();
      const store = new NowPlayingStore(storage);
      store.set("account-a", ep("a"));
      expect(new NowPlayingStore(storage).get("account-a")?.episode.id).toBe(
        "a",
      );
      store.set("account-a", ep("b"));
      expect(new NowPlayingStore(storage).get("account-a")?.episode.id).toBe(
        "b",
      );
      store.clear("account-a");
      expect(new NowPlayingStore(storage).get("account-a")).toBeNull();
    },
  );

  it("ignores corrupt or structurally incomplete saved audio", () => {
    const storage = new MemoryStorage();
    storage.setItem("savi.now-playing:account-a", "not json");
    storage.setItem(
      "savi.now-playing:account-b",
      JSON.stringify({ version: 1, episode: { id: "missing-the-rest" } }),
    );
    const store = new NowPlayingStore(storage);
    expect(store.get("account-a")).toBeNull();
    expect(store.get("account-b")).toBeNull();
  });

  it(
    "does not churn the mounted native player when the same episode is " +
      "reopened",
    () => {
      const store = new NowPlayingStore(new MemoryStorage());
      const first = ep("a");
      store.set("account-a", first, { showKey: "show-1" });
      const listener = vi.fn();
      const unsubscribe = store.subscribe(listener);

      store.set("account-a", ep("a"), { showKey: "show-1" });
      expect(listener).not.toHaveBeenCalled();
      expect(store.get("account-a")?.episode).toBe(first);

      store.set("account-a", ep("a"), { showKey: "show-2" });
      expect(listener).toHaveBeenCalledTimes(1);
      expect(store.get("account-a")?.episode).toBe(first);
      expect(store.get("account-a")?.showKey).toBe("show-2");
      unsubscribe();
    },
  );

  it(
    "refreshes changed metadata without " + "replacing an unchanged episode",
    () => {
      const storage = new MemoryStorage();
      const store = new NowPlayingStore(storage);
      const first = ep("a");
      const next = ep("b");
      store.set("account-a", first, {
        showKey: "show-1",
        episodeQueue: [first, next],
      });
      const listener = vi.fn();
      store.subscribe(listener);

      const refreshed = { ...first, durationMs: 90_000, lineCount: 18 };
      const refreshedNext = { ...next, durationMs: 120_000 };
      store.set("account-a", refreshed, {
        showKey: "show-1",
        episodeQueue: [refreshed, refreshedNext],
      });

      expect(listener).toHaveBeenCalledTimes(1);
      expect(store.get("account-a")?.episode).toEqual(refreshed);
      expect(store.get("account-a")?.episodeQueue).toEqual([
        refreshed,
        refreshedNext,
      ]);
      expect(
        new NowPlayingStore(storage).get("account-a")?.episode.durationMs,
      ).toBe(90_000);
    },
  );
});

it("reloads only the matching account and capture after editing Takes", () => {
  const storage = new MemoryStorage();
  const store = new NowPlayingStore(storage);
  const episode = { ...ep("same-path"), captureId: "first-capture" };
  const replacement = { ...episode, captureId: "other-capture" };
  const options = { autoPlay: true, episodeQueue: [episode, ep("next")] };

  store.set("a", episode, options);
  store.set("b", episode, options);
  store.refreshAfterTakeChange("a", replacement);
  expect(store.get("a")?.takeRevision).toBeUndefined();

  store.refreshAfterTakeChange("a", episode);
  const refreshed = store.get("a");
  expect(refreshed?.takeRevision).toBe(1);
  expect(refreshed?.autoPlay).toBe(false);
  expect(refreshed?.episodeQueue).toEqual(options.episodeQueue);
  expect(store.get("b")?.takeRevision).toBeUndefined();
  expect(store.get("b")?.autoPlay).toBe(true);
  expect(new NowPlayingStore(storage).get("a")?.takeRevision).toBeUndefined();

  store.set("a", replacement, options);
  store.refreshAfterTakeChange("a", episode);
  expect(store.get("a")?.episode).toEqual(replacement);
  expect(store.get("a")?.takeRevision).toBeUndefined();
});
