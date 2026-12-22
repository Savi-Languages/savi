// The roaming audioSync store: cloud load, optimistic write-through, and the
// normalize guard. Uses a real ApiClient over a scripted fetch.

import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiClient, type KeyValueStore } from "./api";
import { DEFAULT_AUDIO_SYNC } from "./drive";
import {
  getAudioSync,
  getAudioSyncForSession,
  isAudioSyncLoadFailed,
  isAudioSyncLoaded,
  loadAudioSync,
  resetAudioSync,
  updateAudioSync,
} from "./audioSyncSettings";

class MemoryStorage implements KeyValueStore {
  private map = new Map<string, string>();
  getItem(k: string): string | null {
    return this.map.get(k) ?? null;
  }
  setItem(k: string, v: string): void {
    this.map.set(k, v);
  }
  removeItem(k: string): void {
    this.map.delete(k);
  }
}

/** ApiClient over a handler that sees (method, path, body). */
function client(
  handler: (
    method: string,
    path: string,
    body: unknown,
  ) => { status?: number; json?: unknown },
) {
  const fn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const body = init?.body ? JSON.parse(init.body as string) : undefined;
    const out = handler(init?.method ?? "GET", url.pathname, body);
    return new Response(JSON.stringify(out.json ?? {}), {
      status: out.status ?? 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  return new ApiClient({
    fetchFn: fn,
    storage: new MemoryStorage(),
    defaultOrigin: "http://c.local",
  });
}

afterEach(() => resetAudioSync());

describe("loadAudioSync", () => {
  it("populates from the cloud settings row and marks loaded", async () => {
    const api = client((method, path) => {
      if (method === "GET" && path === "/v2/settings") {
        return {
          json: {
            settings: {
              audioSync: {
                value: {
                  enabled: true,
                  vaultPath: "Learning/Savi",
                  vaultFolderId: "f1",
                },
                version: 3,
                updatedAtMs: 100,
              },
            },
          },
        };
      }
      return {};
    });

    expect(isAudioSyncLoaded()).toBe(false);
    await loadAudioSync(api);
    expect(isAudioSyncLoaded()).toBe(true);
    expect(getAudioSync()).toEqual({
      enabled: true,
      vaultPath: "Learning/Savi",
      vaultFolderId: "f1",
      // Absent in the stored row = the fragmented-audio migration has not run.
      fragmentMigratedAtMs: null,
    });
  });

  it(
    "ignores an older account load " + "that resolves after a newer one",
    async () => {
      let finish!: (value: { settings: Record<string, unknown> }) => void;
      const first = {
        getSettings: vi.fn(
          () =>
            new Promise((resolve) => {
              finish = resolve;
            }),
        ),
      } as unknown as ApiClient;
      const second = {
        getSettings: vi.fn().mockResolvedValue({
          settings: {
            audioSync: {
              value: {
                enabled: true,
                vaultPath: "Bob",
                vaultFolderId: "bob-folder",
              },
            },
          },
        }),
      } as unknown as ApiClient;
      const stale = loadAudioSync(first);
      await expect(loadAudioSync(second)).resolves.toBe("loaded");
      finish({
        settings: {
          audioSync: {
            value: {
              enabled: true,
              vaultPath: "Alice",
              vaultFolderId: "alice-folder",
            },
          },
        },
      });
      await expect(stale).resolves.toBe("stale");
      expect(getAudioSync().vaultFolderId).toBe("bob-folder");
    },
  );

  it("a sign-out reset invalidates an in-flight account load", async () => {
    let finish!: (value: { settings: Record<string, unknown> }) => void;
    const first = {
      getSettings: vi.fn(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      ),
    } as unknown as ApiClient;
    const stale = loadAudioSync(first);
    resetAudioSync();
    finish({
      settings: {
        audioSync: {
          value: {
            enabled: true,
            vaultPath: "Alice",
            vaultFolderId: "alice-folder",
          },
        },
      },
    });
    await expect(stale).resolves.toBe("stale");
    expect(getAudioSync()).toEqual(DEFAULT_AUDIO_SYNC);
  });

  it("keeps the disabled default when the cloud is unreachable", async () => {
    const api = client(() => ({ status: 500 }));
    await loadAudioSync(api);
    expect(getAudioSync().enabled).toBe(false);
    expect(isAudioSyncLoaded()).toBe(true); // loaded-with-default, not stuck
  });

  it("normalizes a malformed stored value", async () => {
    const api = client(() => ({
      json: {
        settings: {
          audioSync: {
            value: { enabled: "yes", vaultPath: 42 },
            version: 1,
            updatedAtMs: 1,
          },
        },
      },
    }));
    await loadAudioSync(api);
    // enabled coerced to false (only true===true enables); vaultPath falls
    // back.
    expect(getAudioSync()).toEqual({
      enabled: false,
      vaultPath: "Savi",
      vaultFolderId: null,
      fragmentMigratedAtMs: null,
    });
  });
});

describe("a load that FAILED is not a load that found nothing", () => {
  it(
    "records the failure rather than " + "passing the default off as truth",
    async () => {
      // The screen must be able to tell "no vault configured" from "could not
      // ask" — offering setup on the latter overwrites the real cloud row.
      const api = client(() => ({ status: 500 }));
      await loadAudioSync(api);
      expect(isAudioSyncLoaded()).toBe(true);
      expect(isAudioSyncLoadFailed()).toBe(true);
      expect(getAudioSync().vaultFolderId).toBeNull();
    },
  );

  it("clears the flag once a load succeeds", async () => {
    const failing = client(() => ({ status: 500 }));
    await loadAudioSync(failing);
    expect(isAudioSyncLoadFailed()).toBe(true);

    const ok = client(() => ({
      json: {
        settings: {
          audioSync: {
            value: { enabled: true, vaultPath: "Savi", vaultFolderId: "f1" },
            version: 1,
            updatedAtMs: 1,
          },
        },
      },
    }));
    await loadAudioSync(ok);
    expect(isAudioSyncLoadFailed()).toBe(false);
    expect(getAudioSync().vaultFolderId).toBe("f1");
  });

  it("a row-less but SUCCESSFUL response is not a failure", async () => {
    // Genuinely nothing configured yet: the setup form should be offered.
    const api = client(() => ({ json: { settings: {} } }));
    await loadAudioSync(api);
    expect(isAudioSyncLoadFailed()).toBe(false);
    expect(getAudioSync().vaultFolderId).toBeNull();
  });

  it("reset clears the failure too", async () => {
    const api = client(() => ({ status: 500 }));
    await loadAudioSync(api);
    resetAudioSync();
    expect(isAudioSyncLoadFailed()).toBe(false);
  });
});

describe("updateAudioSync", () => {
  it(
    "writes through with the client " + "clock and adopts the winning row",
    async () => {
      let putBody: unknown;
      const api = client((method, path, body) => {
        if (method === "PUT" && path === "/v2/settings/audioSync") {
          putBody = body;
          // The cloud echoes the winning row.
          return {
            json: {
              value: (body as { value: unknown }).value,
              version: 2,
              updatedAtMs: 999,
            },
          };
        }
        return {};
      });

      const next = await updateAudioSync(api, {
        enabled: true,
        vaultFolderId: "fx",
      });
      expect(next.enabled).toBe(true);
      expect(next.vaultFolderId).toBe("fx");
      // updatedAtMs is the client's clock (a positive number), the LWW
      // tiebreaker.
      expect(typeof (putBody as { updatedAtMs: number }).updatedAtMs).toBe(
        "number",
      );
      expect((putBody as { updatedAtMs: number }).updatedAtMs).toBeGreaterThan(
        0,
      );
    },
  );

  it(
    "reflects the cloud's winning value " + "when this write lost the LWW race",
    async () => {
      const api = client(() => ({
        // Server rejects our write and returns the previously-stored row.
        json: {
          value: { enabled: false, vaultPath: "Other", vaultFolderId: null },
          version: 5,
          updatedAtMs: 10_000,
        },
      }));
      const next = await updateAudioSync(api, { enabled: true });
      expect(next).toEqual({
        enabled: false,
        vaultPath: "Other",
        vaultFolderId: null,
        fragmentMigratedAtMs: null,
      });
    },
  );
});

describe("loadAudioSync sequencing", () => {
  afterEach(() => resetAudioSync());

  it(
    "a stale load that fails late can't flip " +
      "a newer successful load to 'failed'",
    async () => {
      let failFirst!: () => void;
      const slow = {
        getSettings: () =>
          new Promise(
            (_, reject) => (failFirst = () => reject(new Error("offline"))),
          ),
      } as unknown as ApiClient;
      const fast = {
        getSettings: async () => ({
          settings: { audioSync: { value: { enabled: true }, updatedAtMs: 1 } },
        }),
      } as unknown as ApiClient;
      const first = loadAudioSync(slow); // e.g. the boot load
      await loadAudioSync(fast); // Retry, answered first
      failFirst();
      await first;
      expect(isAudioSyncLoadFailed()).toBe(false);
      expect(getAudioSync().enabled).toBe(true);
    },
  );

  it(
    "a load still in flight at sign-out " +
      "doesn't repopulate the reset store",
    async () => {
      let answer!: () => void;
      const pending = {
        getSettings: () =>
          new Promise(
            (resolve) =>
              (answer = () =>
                resolve({
                  settings: {
                    audioSync: { value: { enabled: true }, updatedAtMs: 1 },
                  },
                })),
          ),
      } as unknown as ApiClient;
      const load = loadAudioSync(pending);
      resetAudioSync();
      answer();
      await load;
      expect(getAudioSync().enabled).toBe(false);
      expect(isAudioSyncLoaded()).toBe(false);
    },
  );
});

it(
  "a refresh cannot turn a successful save into a failure or overwrite it " +
    "late",
  async () => {
    let save!: (value: unknown) => void;
    let read!: (value: unknown) => void;
    const api = {
      putSetting: () =>
        new Promise((r) => {
          save = r;
        }),
      getSettings: () =>
        new Promise((r) => {
          read = r;
        }),
    } as unknown as ApiClient;
    const write = updateAudioSync(api, { enabled: true });
    const load = loadAudioSync(api);
    save({ value: { enabled: true, vaultFolderId: "saved" } });
    await expect(write).resolves.toMatchObject({
      enabled: true,
      vaultFolderId: "saved",
    });
    read({ settings: {} });
    await expect(load).resolves.toBe("stale");
    expect(getAudioSync().vaultFolderId).toBe("saved");
  },
);

it("a save from a signed-out account cannot repopulate settings", async () => {
  let save!: (value: unknown) => void;
  const api = {
    putSetting: () =>
      new Promise((r) => {
        save = r;
      }),
  } as unknown as ApiClient;
  const write = updateAudioSync(api, { enabled: true });
  resetAudioSync();
  save({ value: { enabled: true, vaultFolderId: "old" } });
  await expect(write).rejects.toThrow("account");
  expect(getAudioSync().enabled).toBe(false);
});

it("merges two quick edits against the first server winner", async () => {
  resetAudioSync();
  const writes: unknown[] = [];
  const api = {
    putSetting: async (_key: string, value: object) => {
      writes.push(value);
      return { value: { ...value, vaultFolderId: "chosen" } };
    },
  } as unknown as ApiClient;
  const a = updateAudioSync(api, { enabled: true });
  const b = updateAudioSync(api, { vaultPath: "New folder" });
  await Promise.all([a, b]);
  expect(writes[1]).toMatchObject({
    vaultPath: "New folder",
    vaultFolderId: "chosen",
    enabled: true,
  });
});

it("does not dispatch a queued save after switching accounts", async () => {
  resetAudioSync();
  let writes = 0;
  const api = {
    putSetting: async () => {
      writes++;
      return { value: {} };
    },
  } as unknown as ApiClient;
  const a = updateAudioSync(api, { enabled: true });
  const b = updateAudioSync(api, { vaultPath: "A" });
  resetAudioSync();
  const results = await Promise.allSettled([a, b]);
  expect(results.map((r) => r.status)).toEqual(["rejected", "rejected"]);
  expect(writes).toBe(1);
});

it("rejects a pending vault write after switching accounts", async () => {
  let token = "account-a";
  let finish!: () => void;
  const api = {
    get token() {
      return token;
    },
    getSettings: async () => ({
      settings: {
        audioSync: {
          value: {
            enabled: true,
            vaultFolderId: token + "-vault",
          },
        },
      },
    }),
    putSetting: () =>
      new Promise((resolve) => {
        finish = () =>
          resolve({
            value: { enabled: true, vaultFolderId: "account-a-vault" },
          });
      }),
  } as unknown as ApiClient;

  await loadAudioSync(api);
  const pending = updateAudioSync(api, { enabled: true });
  token = "account-b";
  expect(getAudioSyncForSession(token).enabled).toBe(false);
  await loadAudioSync(api);
  expect(getAudioSyncForSession(token).vaultFolderId).toBe("account-b-vault");
  finish();
  await expect(pending).rejects.toThrow(/account changed/);
  expect(getAudioSync().vaultFolderId).toBe("account-b-vault");
});
