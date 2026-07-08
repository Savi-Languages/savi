// The app-wide target language (appLang): cloud load on sign-in + write-through
// on change, sharing the "targetLanguage" cloud key with the browser extension.
// Uses a real ApiClient over a scripted fetch, like audioSyncSettings.test.

import { beforeEach, describe, expect, it } from "vitest";
import { ApiClient, type KeyValueStore } from "./api";
import { getAppLang, loadAppLang, setAppLang } from "./appLang";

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
function client(handler: (method: string, path: string, body: unknown) => { status?: number; json?: unknown }) {
  const fn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const body = init?.body ? JSON.parse(init.body as string) : undefined;
    const out = handler(init?.method ?? "GET", url.pathname, body);
    return new Response(JSON.stringify(out.json ?? {}), {
      status: out.status ?? 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  return new ApiClient({ fetchFn: fn, storage: new MemoryStorage(), defaultOrigin: "http://c.local" });
}

const flush = () => new Promise((r) => setTimeout(r, 0));

// Reset the module-level value between tests (no reset export; setting a known
// baseline is enough since reads are in-memory in the node test env).
beforeEach(() => setAppLang("ja"));

describe("loadAppLang", () => {
  it("adopts the roaming targetLanguage from the cloud", async () => {
    const api = client((method, path) => {
      if (method === "GET" && path === "/v2/settings") {
        return { json: { settings: { targetLanguage: { value: "es", version: 2, updatedAtMs: 100 } } } };
      }
      return {};
    });

    await loadAppLang(api);
    expect(getAppLang()).toBe("es");
  });

  it("keeps the local value when the cloud has no targetLanguage row", async () => {
    setAppLang("es");
    const api = client(() => ({ json: { settings: { audioSync: { value: {}, version: 1, updatedAtMs: 1 } } } }));

    await loadAppLang(api);
    expect(getAppLang()).toBe("es");
  });

  it("keeps the local value when the cloud is unreachable", async () => {
    setAppLang("fr");
    const api = client(() => ({ status: 500 }));

    await loadAppLang(api);
    expect(getAppLang()).toBe("fr");
  });
});

describe("setAppLang", () => {
  it("writes through to the targetLanguage key with the client clock", async () => {
    let putPath: string | undefined;
    let putBody: unknown;
    const api = client((method, path, body) => {
      if (method === "PUT") {
        putPath = path;
        putBody = body;
        return { json: { value: (body as { value: unknown }).value, version: 2, updatedAtMs: 999 } };
      }
      return {};
    });

    setAppLang("es", api);
    expect(getAppLang()).toBe("es"); // updated synchronously

    await flush();
    expect(putPath).toBe("/v2/settings/targetLanguage");
    expect((putBody as { value: string }).value).toBe("es");
    expect(typeof (putBody as { updatedAtMs: number }).updatedAtMs).toBe("number");
    expect((putBody as { updatedAtMs: number }).updatedAtMs).toBeGreaterThan(0);
  });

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
