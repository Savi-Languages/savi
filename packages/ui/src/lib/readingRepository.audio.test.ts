import { Cache, doc, server } from "./readingRepository.testFixtures";
import { expect, it, vi } from "vitest";
import * as settings from "./audioSyncSettings";
import { loadReadingAudio, uploadReadingAudio } from "./readingAudio";
import { api, drive } from "./instances";
import { readingAccountScope } from "./readingRepository";
import { DriveClient } from "./drive";
import { ApiError } from "./api";
import {
  ReadingRepository,
  type ReadingAudioStorage,
} from "./readingRepository";
import { emptyReadingProgress } from "./reading";

it(
  "checks audio presence using keys " + "without loading audiobook bytes",
  async () => {
    const cache = new Cache();
    const keys: string[] = [];
    const keyed = Object.assign(cache, {
      has: async (key: string) => {
        keys.push(key);
        return key.endsWith(":audio:present");
      },
    });
    cache.get = async () => {
      throw Error("Audio bytes must not be read by the library");
    };
    const repository = new ReadingRepository("presence-test", keyed);
    expect(await repository.hasAudio("present")).toBe(true);
    expect(await repository.hasAudio("missing")).toBe(false);
    expect(keys).toEqual([
      "account:presence-test:audio:present",
      "account:presence-test:audio:missing",
    ]);
    expect(await repository.localAudioIds(["present", "missing"])).toEqual(
      new Set(["present"]),
    );
  },
);

it("a late audio restore returns and retains the replacement", async () => {
  const cache = new Cache();
  const repo = new ReadingRepository("audio", cache);
  expect(await repo.audio(doc.id)).toBeUndefined();
  await repo.setAudio(doc.id, new Blob(["new"]));
  const loaded = await repo.restoreAudio(doc.id, new Blob(["old"]));
  expect(await loaded.text()).toBe("new");
  const fresh = new ReadingRepository("audio", cache);
  expect(await (await fresh.audio(doc.id))?.text()).toBe("new");
});

it("rejects a Drive upload completed after audio replacement", async () => {
  api.setToken("dev:upload");
  const repo = new ReadingRepository(readingAccountScope(), new Cache());
  await repo.setAudio(doc.id, new Blob(["A"]));
  vi.spyOn(settings, "getAudioSync").mockReturnValue({
    ...settings.getAudioSync(),
    enabled: true,
    vaultFolderId: "folder",
  });
  vi.spyOn(drive, "listSaviFiles").mockResolvedValue([]);
  vi.spyOn(drive, "resumableCreate").mockImplementation(async () => {
    await repo.setAudio(doc.id, new Blob(["B"]));
    return { id: "drive-A", name: "audio" };
  });
  try {
    await expect(
      uploadReadingAudio(repo, {
        document: doc,
        version: 1,
        updatedAtMs: 1,
        progress: emptyReadingProgress(),
      }),
    ).rejects.toThrow("Audio was replaced");
    expect(await (await repo.audio(doc.id))?.text()).toBe("B");
  } finally {
    vi.restoreAllMocks();
  }
});

it("never restores audio from Drive after switching accounts", async () => {
  api.setToken("dev:before");
  const repo = new ReadingRepository(readingAccountScope(), new Cache());
  vi.spyOn(settings, "getAudioSync").mockReturnValue({
    ...settings.getAudioSync(),
    enabled: true,
  });
  const get = vi.spyOn(drive, "getMedia").mockResolvedValue(Response.json({}));
  vi.spyOn(repo, "audio").mockImplementation(async () => {
    api.setToken("dev:after");
    return undefined;
  });
  try {
    await expect(
      loadReadingAudio(repo, {
        document: doc,
        version: 1,
        updatedAtMs: 1,
        progress: { ...emptyReadingProgress(), audioFileId: "old" },
      }),
    ).rejects.toThrow("Account changed");
    expect(get).not.toHaveBeenCalled();
  } finally {
    vi.restoreAllMocks();
  }
});

it("honors Drive opt-out while resolving a recording", async () => {
  api.setToken("dev:device");
  const repo = new ReadingRepository(readingAccountScope(), new Cache());
  await repo.setAudio(doc.id, new Blob(["recording"]));
  const prefs = {
    ...settings.getAudioSync(),
    enabled: true,
    vaultFolderId: "F",
  };
  const sync = vi.spyOn(settings, "getAudioSync").mockReturnValue(prefs);
  vi.spyOn(drive, "listSaviFiles").mockImplementation(async () => {
    sync.mockReturnValue({ ...prefs, enabled: false });
    return [];
  });
  const upload = vi
    .spyOn(drive, "resumableCreate")
    .mockRejectedValue(Error("upload started"));
  try {
    await expect(
      uploadReadingAudio(repo, {
        document: doc,
        version: 1,
        updatedAtMs: 1,
        progress: emptyReadingProgress(),
      }),
    ).rejects.toThrow("Audio sync changed");
    expect(upload).not.toHaveBeenCalled();
  } finally {
    vi.restoreAllMocks();
  }
});

it(
  "moves legacy IndexedDB audio into verified native storage before " +
    "deleting it",
  async () => {
    const cache = new Cache();
    const key = "account:durable:audio:" + doc.id;
    await cache.put(key, {
      bytes: await new Blob(["legacy-audio"], {
        type: "audio/m4a",
      }).arrayBuffer(),
      type: "audio/m4a",
    });
    const files = new Map<string, Blob>();
    const storage: ReadingAudioStorage = {
      has: async (scope, id) => files.has(scope + id),
      read: async (scope, id) => files.get(scope + id),
      write: async (scope, id, audio) => {
        files.set(
          scope + id,
          audio instanceof Blob
            ? audio
            : new Blob([audio.bytes], { type: audio.type }),
        );
      },
      remove: async (scope, id) => {
        files.delete(scope + id);
      },
      source: async (scope, id) =>
        files.has(scope + id)
          ? {
              url: "capacitor://reading/" + id,
              type: files.get(scope + id)!.type,
            }
          : undefined,
    };
    const repository = new ReadingRepository(
      "durable",
      cache,
      async () => {
        throw new ApiError(0, "offline");
      },
      storage,
    );

    expect(await repository.audioSource(doc.id)).toEqual({
      url: "capacitor://reading/" + doc.id,
      type: "audio/m4a",
    });
    expect(await files.get("durable" + doc.id)!.text()).toBe("legacy-audio");
    expect(await cache.get(key)).toBeUndefined();
  },
);

it("keeps the legacy copy when durable audio verification fails", async () => {
  const cache = new Cache();
  const key = "account:durable-failure:audio:" + doc.id;
  await cache.put(key, {
    bytes: await new Blob(["legacy-audio"]).arrayBuffer(),
    type: "audio/m4a",
  });
  const storage: ReadingAudioStorage = {
    has: async () => false,
    read: async () => undefined,
    write: async () => {
      throw Error("disk full");
    },
    remove: async () => {},
    source: async () => undefined,
  };
  const repository = new ReadingRepository(
    "durable-failure",
    cache,
    async () => {
      throw new ApiError(0, "offline");
    },
    storage,
  );

  await expect(repository.audioSource(doc.id)).rejects.toThrow("disk full");
  expect(await cache.get(key)).toBeDefined();
});

it.each([false, true])(
  "honors opt-out during the Drive handshake (disabled: %s)",
  async (disable) => {
    api.setToken("dev:handshake");
    const repo = new ReadingRepository(readingAccountScope(), new Cache());
    await repo.setAudio(doc.id, new Blob(["fixture audio"]));
    const enabled = {
      ...settings.getAudioSync(),
      enabled: true,
      vaultFolderId: "fixture-folder",
    };
    const setting = vi.spyOn(settings, "getAudioSync").mockReturnValue(enabled);
    let start!: () => void;
    const started = new Promise<void>((resolve) => {
      start = resolve;
    });
    let finish!: (response: Response) => void;
    const session = new Promise<Response>((resolve) => {
      finish = resolve;
    });
    const put = vi.fn(() => Response.json({ id: "fixture-file" }));
    const client = new DriveClient({
      mintToken: async () => ({
        accessToken: "fixture",
        expiresAtMs: Date.now() + 3600_000,
      }),
      fetchFn: async (_, init) => {
        if (init?.method === "PUT") return put();
        start();
        return session;
      },
    });
    vi.spyOn(drive, "listSaviFiles").mockResolvedValue([]);
    vi.spyOn(drive, "resumableCreate").mockImplementation(
      client.resumableCreate.bind(client),
    );
    try {
      const result = uploadReadingAudio(repo, {
        document: doc,
        version: 1,
        updatedAtMs: 1,
        progress: emptyReadingProgress(),
      });
      const assertion = disable
        ? expect(result).rejects.toThrow("Audio sync changed")
        : expect(result).resolves.toBe("fixture-file");
      await started;
      if (disable) setting.mockReturnValue({ ...enabled, enabled: false });
      finish(
        new Response(null, {
          headers: { location: "https://drive.invalid/session" },
        }),
      );
      await assertion;
      expect(put).toHaveBeenCalledTimes(disable ? 0 : 1);
    } finally {
      vi.restoreAllMocks();
    }
  },
);

it.each(["replace", "delete"])(
  "orders a blocked legacy migration before a later %s",
  async (operation) => {
    const cache = new Cache();
    const key = "account:durable:audio:" + doc.id;
    await cache.put(key, new Blob(["old"]));
    let start!: () => void, resume!: () => void;
    const started = new Promise<void>((resolve) => {
      start = resolve;
    });
    const paused = new Promise<void>((resolve) => {
      resume = resolve;
    });
    let current: Blob | undefined;
    const storage: ReadingAudioStorage = {
      has: async () => !!current,
      read: async () => current,
      write: async (_scope, _id, data) => {
        const blob = data instanceof Blob ? data : new Blob([data.bytes]);
        if ((await blob.text()) === "old") {
          start();
          await paused;
        }
        current = blob;
      },
      remove: async () => {
        current = undefined;
      },
      source: async () =>
        current ? { url: "file:///book", type: "audio/m4a" } : undefined,
    };
    const repo = new ReadingRepository("durable", cache, undefined, storage);
    const migration = repo.audioSource(doc.id);
    await started;
    const change =
      operation === "replace"
        ? repo.setAudio(doc.id, new Blob(["new"]))
        : repo.removeAudio(doc.id);
    await new Promise((resolve) => setTimeout(resolve, 0));
    resume();
    await Promise.all([migration, change]);
    expect(await (await repo.audio(doc.id))?.text()).toBe(
      operation === "replace" ? "new" : undefined,
    );
  },
);

it("removes only the selected account’s local audiobook", async () => {
  const disk = new Cache();
  const owner = new ReadingRepository("alice", disk, server().request);
  const other = new ReadingRepository("bob", disk, server().request);
  const file = { bytes: new ArrayBuffer(9), type: "audio/mpeg" };
  await owner.add(doc, file);
  await other.setAudio(doc.id, file);
  await owner.setAudio("second", file);
  await owner.removeLocalAudio(doc.id);
  expect(await owner.hasAudio(doc.id)).toBe(false);
  expect(await owner.hasAudio("second")).toBe(true);
  expect(await other.hasAudio(doc.id)).toBe(true);
  expect((await owner.open(doc.id)).record.document.title).toBe(doc.title);
});
