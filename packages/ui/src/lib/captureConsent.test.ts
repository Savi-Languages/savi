// Capture consent (SV-37): the record that the user was told what Savi listens
// to. Uses a real ApiClient over a scripted fetch, like appLang.test.

import { beforeEach, describe, expect, it } from "vitest";
import { ApiClient, type KeyValueStore } from "./api";
import {
  CONSENT_VERSION,
  acceptCaptureConsent,
  getConsentState,
  loadCaptureConsent,
  resetCaptureConsent,
} from "./captureConsent";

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

const KEY = "captureConsent";

/** An ApiClient whose GET /v2/settings returns `settings`, and whose PUT
 *  records what it was sent (or fails, when `putFails`). */
function client(settings: Record<string, unknown>, putFails = false) {
  const puts: Array<{ key: string; body: unknown }> = [];
  const api = new ApiClient({
    defaultOrigin: "https://cloud.test",
    storage: new MemoryStorage(),
    fetchFn: async (input, init) => {
      const url = String(input);
      if (url.endsWith("/v2/settings") && (init?.method ?? "GET") === "GET") {
        return new Response(JSON.stringify({ settings }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("/v2/settings/")) {
        if (putFails) return new Response("boom", { status: 500 });
        puts.push({ key: decodeURIComponent(url.split("/v2/settings/")[1]), body: JSON.parse(String(init?.body)) });
        return new Response(JSON.stringify({ key: "k", value: null, updatedAtMs: 1 }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response("not found", { status: 404 });
    },
  });
  api.setToken("token");
  return { api, puts };
}

beforeEach(() => resetCaptureConsent());

describe("loadCaptureConsent", () => {
  it("starts unknown, so nothing renders on a guess", () => {
    // The load is async and runs after the first render. A two-state model
    // would flash the disclosure at somebody who accepted months ago.
    expect(getConsentState().status).toBe("unknown");
  });

  it("reads an accepted record", async () => {
    const { api } = client({
      [KEY]: { value: { acceptedAtMs: 1_700_000_000_000, version: CONSENT_VERSION }, updatedAtMs: 1 },
    });
    await loadCaptureConsent(api);
    const state = getConsentState();
    expect(state.status).toBe("accepted");
    expect(state.status === "accepted" && state.consent.acceptedAtMs).toBe(1_700_000_000_000);
  });

  it("asks when the account has no record", async () => {
    const { api } = client({});
    await loadCaptureConsent(api);
    expect(getConsentState().status).toBe("needed");
  });

  it("re-asks when the record predates the current disclosure", async () => {
    // A stale version means the user agreed to something we no longer say. The
    // record has to mean what it claims, so it does not carry forward.
    const { api } = client({
      [KEY]: { value: { acceptedAtMs: 1, version: CONSENT_VERSION - 1 }, updatedAtMs: 1 },
    });
    await loadCaptureConsent(api);
    expect(getConsentState().status).toBe("needed");
  });

  it("re-asks on a malformed record rather than assuming consent", async () => {
    for (const value of [null, {}, { version: CONSENT_VERSION }, { acceptedAtMs: "yes", version: 1 }]) {
      resetCaptureConsent();
      const { api } = client({ [KEY]: { value, updatedAtMs: 1 } });
      await loadCaptureConsent(api);
      expect(getConsentState().status, JSON.stringify(value)).toBe("needed");
    }
  });

  it("exposes a retryable error when the cloud is unreachable", async () => {
    // Not "needed": a network blip must not re-ask somebody who already agreed.
    // Not "accepted" either — the caller waits rather than opening the app.
    const api = new ApiClient({
      defaultOrigin: "https://cloud.test",
      storage: new MemoryStorage(),
      fetchFn: async () => {
        throw new Error("offline");
      },
    });
    api.setToken("token");
    await loadCaptureConsent(api);
    expect(getConsentState().status).toBe("error");
  });
});

describe("acceptCaptureConsent", () => {
  it("writes the record under the roaming settings key", async () => {
    const { api, puts } = client({});
    await loadCaptureConsent(api);
    await acceptCaptureConsent(api);

    expect(getConsentState().status).toBe("accepted");
    expect(puts).toHaveLength(1);
    expect(puts[0].key).toBe(KEY);
    const body = puts[0].body as { value: { version: number; acceptedAtMs: number } };
    expect(body.value.version).toBe(CONSENT_VERSION);
    expect(body.value.acceptedAtMs).toBeGreaterThan(0);
  });

  it("does NOT accept locally when the write fails", async () => {
    // The one outcome this must never produce: the app opens and starts
    // listening with no record on file. Unlike the other roaming settings,
    // this write is deliberately not optimistic.
    const { api } = client({}, true);
    await loadCaptureConsent(api);
    expect(getConsentState().status).toBe("needed");

    await expect(acceptCaptureConsent(api)).rejects.toThrow();
    expect(getConsentState().status).toBe("needed");
  });
});

describe("resetCaptureConsent", () => {
  it("clears the record on sign-out so the next account is asked", async () => {
    const { api } = client({
      [KEY]: { value: { acceptedAtMs: 1, version: CONSENT_VERSION }, updatedAtMs: 1 },
    });
    await loadCaptureConsent(api);
    expect(getConsentState().status).toBe("accepted");

    resetCaptureConsent();
    expect(getConsentState().status).toBe("unknown");
  });
});

it('ignores an accepted response after sign-out',async()=>{
 let reply!:(r:Response)=>void;
 const api=new ApiClient({defaultOrigin:'https://cloud.test',storage:new MemoryStorage(),fetchFn:()=>new Promise(resolve=>{reply=resolve;})});
 api.setToken('alice');const loading=loadCaptureConsent(api);resetCaptureConsent();api.setToken('bob');
 reply(new Response(JSON.stringify({settings:{captureConsent:{value:{version:CONSENT_VERSION,acceptedAtMs:1}}}}),{headers:{'content-type':'application/json'}}));
 await loading;expect(getConsentState().status).toBe('unknown');
});

function deferredConsentClient() {
 let finish!:(r:Response)=>void;
 let first=true;
 const api=new ApiClient({defaultOrigin:"https://cloud.test",storage:new MemoryStorage(),fetchFn:async(_input,init)=>{
  if((init?.method??"GET")==="GET" && first){first=false;return new Promise<Response>(r=>{finish=r});}
  return consentResponse();
 }});
 api.setToken("first");return {api,finish:()=>finish(consentResponse())};
}
function consentResponse(){return new Response(JSON.stringify({settings:{captureConsent:{value:{acceptedAtMs:1,version:CONSENT_VERSION}}}}),{status:200});}
it("a same-account settings write during consent loading recovers instead of getting stuck",async()=>{
 const {api,finish}=deferredConsentClient();const pending=loadCaptureConsent(api);
 await api.putSetting("targetLanguage","ja",2);finish();await pending;
 expect(getConsentState().status).toBe("accepted");
});
it("an old token's failed consent load cannot overwrite a newer accepted load",async()=>{
 const {api,finish}=deferredConsentClient();const pending=loadCaptureConsent(api);
 api.setToken("refreshed");await loadCaptureConsent(api);expect(getConsentState().status).toBe("accepted");
 finish();await pending;expect(getConsentState().status).toBe("accepted");
});
it("reset fences a pending consent load even without a subsequent load",async()=>{
 const {api,finish}=deferredConsentClient();const pending=loadCaptureConsent(api);
 resetCaptureConsent();finish();await pending;expect(getConsentState().status).toBe("unknown");
});
