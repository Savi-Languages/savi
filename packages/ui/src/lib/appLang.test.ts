// The app-wide target language (appLang): cloud load on sign-in + write-through
// on change, sharing the "targetLanguage" cloud key with the browser extension.
// Uses a real ApiClient over a scripted fetch, like audioSyncSettings.test.

import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiClient, type KeyValueStore } from "./api";
import {
  LANGS,
  getAppLang,
  langName,
  loadAppLang,
  resetAppLang,
  setAppLang,
  subscribeToAppLang,
} from "./appLang";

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

const flush = () => new Promise((r) => setTimeout(r, 0));

// Reset the module-level value between tests (no reset export; setting a known
// baseline is enough since reads are in-memory in the node test env).
beforeEach(() => setAppLang("ja"));

describe("loadAppLang", () => {
  it("adopts the roaming targetLanguage from the cloud", async () => {
    const api = client((method, path) => {
      if (method === "GET" && path === "/v2/settings") {
        return {
          json: {
            settings: {
              targetLanguage: { value: "es", version: 2, updatedAtMs: 100 },
            },
          },
        };
      }
      return {};
    });

    await loadAppLang(api);
    expect(getAppLang()).toBe("es");
  });

  it(
    "ignores an older account response " + "that resolves after the next load",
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
        getSettings: vi
          .fn()
          .mockResolvedValue({ settings: { targetLanguage: { value: "de" } } }),
      } as unknown as ApiClient;
      const stale = loadAppLang(first);
      await loadAppLang(second);
      finish({ settings: { targetLanguage: { value: "es" } } });
      await stale;
      expect(getAppLang()).toBe("de");
    },
  );

  it(
    "does not let a pending cloud load " + "overwrite an explicit local choice",
    async () => {
      let finish!: (value: { settings: Record<string, unknown> }) => void;
      const pending = {
        getSettings: vi.fn(
          () =>
            new Promise((resolve) => {
              finish = resolve;
            }),
        ),
      } as unknown as ApiClient;
      const load = loadAppLang(pending);
      setAppLang("fr");
      finish({ settings: { targetLanguage: { value: "es" } } });
      await load;
      expect(getAppLang()).toBe("fr");
    },
  );

  it(
    "uses the default when the next account has no row and ignores the " +
      "previous account's load",
    async () => {
      setAppLang("es");
      let finish!: (value: { settings: Record<string, unknown> }) => void;
      const pending = {
        getSettings: vi.fn(
          () =>
            new Promise((resolve) => {
              finish = resolve;
            }),
        ),
      } as unknown as ApiClient;
      const load = loadAppLang(pending);
      resetAppLang();
      const next = {
        getSettings: vi.fn().mockResolvedValue({ settings: {} }),
      } as unknown as ApiClient;
      await loadAppLang(next);
      finish({ settings: { targetLanguage: { value: "es" } } });
      await load;
      expect(getAppLang()).toBe("ja");
    },
  );

  it(
    "keeps the local value when the " + "cloud has no targetLanguage row",
    async () => {
      setAppLang("es");
      const api = client(() => ({
        json: {
          settings: { audioSync: { value: {}, version: 1, updatedAtMs: 1 } },
        },
      }));

      await loadAppLang(api);
      expect(getAppLang()).toBe("es");
    },
  );

  it("keeps the local value when the cloud is unreachable", async () => {
    setAppLang("fr");
    const api = client(() => ({ status: 500 }));

    await loadAppLang(api);
    expect(getAppLang()).toBe("fr");
  });
});

describe("setAppLang", () => {
  it(
    "writes through to the targetLanguage " + "key with the client clock",
    async () => {
      let putPath: string | undefined;
      let putBody: unknown;
      const api = client((method, path, body) => {
        if (method === "PUT") {
          putPath = path;
          putBody = body;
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

      setAppLang("es", api);
      expect(getAppLang()).toBe("es"); // updated synchronously

      await flush();
      expect(putPath).toBe("/v2/settings/targetLanguage");
      expect((putBody as { value: string }).value).toBe("es");
      expect(typeof (putBody as { updatedAtMs: number }).updatedAtMs).toBe(
        "number",
      );
      expect((putBody as { updatedAtMs: number }).updatedAtMs).toBeGreaterThan(
        0,
      );
    },
  );

  it("does not touch the cloud when no api is passed", async () => {
    let called = false;
    const api = client(() => {
      called = true;
      return {};
    });
    // Deliberately not passing api here.
    setAppLang("de");
    expect(getAppLang()).toBe("de");

    await flush();
    expect(called).toBe(false);
    // Sanity: the client would have flipped `called` if used.
    void api;
  });
});

describe("language display names", () => {
  it("names every selectable language", () => {
    // A code with no name renders as the bare code, which is what the selector
    // showed before 0.47.0 — fine as a fallback, wrong as the normal case.
    for (const code of LANGS) {
      expect(langName(code)).not.toBe(code);
      expect(langName(code).length).toBeGreaterThan(0);
    }
  });

  it("falls back to the code for anything unlisted", () => {
    // A value set on another device (or hand-edited) must stay selectable and
    // must not be silently renamed to something else.
    expect(langName("pt-BR")).toBe("pt-BR");
    expect(langName("")).toBe("");
  });
});

describe("subscribeToAppLang", () => {
  it("notifies on change and stops after unsubscribe", () => {
    // The desktop host uses this to re-scope its daemon's ambient capture, so
    // a missed notification means capture keeps recording the old language.
    setAppLang("es");
    let seen: string[] = [];
    const off = subscribeToAppLang(() => seen.push(getAppLang()));

    setAppLang("fr");
    expect(seen).toEqual(["fr"]);

    // Setting the SAME value must not re-notify — the push is a network call.
    setAppLang("fr");
    expect(seen).toEqual(["fr"]);

    off();
    setAppLang("de");
    expect(seen).toEqual(["fr"]);
  });
});

it(
  "a successful language choice fences " + "a read begun during the save",
  async () => {
    let save!: () => void;
    let read!: (value: unknown) => void;
    const api = {
      putSetting: () =>
        new Promise<void>((r) => {
          save = r;
        }),
      getSettings: () =>
        new Promise((r) => {
          read = r;
        }),
    } as unknown as ApiClient;
    setAppLang("es", api);
    const load = loadAppLang(api);
    save();
    await Promise.resolve();
    read({ settings: { targetLanguage: { value: "ja" } } });
    expect(await load).toBe("stale");
    expect(getAppLang()).toBe("es");
  },
);

it("adopts the server’s newer language choice", async () => {
  const api = client(() => ({ json: { value: "de" } }));
  setAppLang("es", api);
  await flush();
  expect(getAppLang()).toBe("de");
});
