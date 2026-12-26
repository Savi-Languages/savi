// DriveClient unit tests against a scripted fetch (vitest runs in node —
// Request/Response/Headers come from undici globals).

import { describe, expect, it, vi } from "vitest";
import {
  DriveClient,
  DriveError,
  escapeQueryValue,
  vaultSegments,
  type MintedToken,
} from "./drive";

interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: string;
}

/** A fetch double: a queue of responder functions, plus a call ledger. */
function scriptedFetch(responders: Array<(call: Call) => Response>) {
  const calls: Call[] = [];
  let i = 0;
  const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const call: Call = {
      url,
      method: init?.method ?? "GET",
      headers,
      body: typeof init?.body === "string" ? init.body : undefined,
    };
    calls.push(call);
    const responder = responders[Math.min(i, responders.length - 1)];
    i += 1;
    return responder(call);
  }) as unknown as typeof fetch;
  return { fetchFn, calls };
}

function jsonRes(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

const freshToken = (): MintedToken => ({
  accessToken: "tok-1",
  expiresAtMs: Date.now() + 3600_000,
});

it("preserves Drive error reasons and only backs off actual rate limits", async () => {
  for (const reason of ["userRateLimitExceeded", "rateLimitExceeded", "storageQuotaExceeded", "insufficientFilePermissions", "appPropertiesLimitExceeded"]) {
    const drive = new DriveClient({ mintToken: async () => freshToken(), fetchFn: scriptedFetch([
      () => jsonRes({ error: { message: "Private file name must not leak", errors: [{ reason }] } }, 403),
    ]).fetchFn });
    const error = await drive.listSaviFiles().catch(e => e);
    expect(error).toBeInstanceOf(DriveError);
    expect(error.reason).toBe(reason);
    expect(error.rateLimited).toBe(["userRateLimitExceeded", "rateLimitExceeded"].includes(reason));
    expect(error.message).not.toContain("Private file");
  }
  expect(new DriveError(429, "busy").rateLimited).toBe(true);
  expect(new DriveError(403, "forbidden").rateLimited).toBe(false);
});

describe("file metadata", () => {
  it("reads trash state and normalizes the byte count for verification", async () => {
    const { fetchFn, calls } = scriptedFetch([() => jsonRes({
      id: "track/1", name: "Episode.srt", size: "18",
      md5Checksum: "checksum", trashed: false,
    })]);
    const drive = new DriveClient({ mintToken: async () => freshToken(), fetchFn });

    await expect(drive.getMetadata("track/1")).resolves.toMatchObject({
      id: "track/1", size: 18, md5Checksum: "checksum", trashed: false,
    });
    const url = new URL(calls[0].url);
    expect(url.pathname).toBe("/drive/v3/files/track%2F1");
    expect(url.searchParams.get("fields")?.split(",")).toContain("trashed");
  });

  it("rejects a stale response if the Drive account changes while reading it", async () => {
    const { fetchFn } = scriptedFetch([() => ({
      ok: true,
      json: async () => {
        drive.clearToken();
        return { id: "track", name: "Episode.srt", trashed: false };
      },
    }) as Response]);
    const drive = new DriveClient({ mintToken: async () => freshToken(), fetchFn });

    await expect(drive.getMetadata("track")).rejects.toThrow("Account changed");
  });
});

describe("query helpers", () => {
  it("escapes single quotes and backslashes for Drive q literals", () => {
    expect(escapeQueryValue("Bob's \\ folder")).toBe("Bob\\'s \\\\ folder");
  });

  it("splits vault paths, dropping empty and dot segments", () => {
    expect(vaultSegments(" Learning / Japanese / Savi ")).toEqual([
      "Learning",
      "Japanese",
      "Savi",
    ]);
    expect(vaultSegments("/./Savi//")).toEqual(["Savi"]);
  });
});

describe("access token", () => {
  it("caches a minted token and only re-mints near expiry", async () => {
    const mintToken = vi.fn(async () => freshToken());
    const { fetchFn } = scriptedFetch([() => jsonRes({})]);
    const drive = new DriveClient({ mintToken, fetchFn });

    expect(await drive.accessToken()).toBe("tok-1");
    expect(await drive.accessToken()).toBe("tok-1");
    expect(mintToken).toHaveBeenCalledTimes(1);
  });

  it("re-mints a token expiring within the slack window", async () => {
    let n = 0;
    const mintToken = vi.fn(async () => ({
      accessToken: `tok-${++n}`,
      expiresAtMs: Date.now() + 10_000, // inside the 60s slack → always stale
    }));
    const { fetchFn } = scriptedFetch([() => jsonRes({})]);
    const drive = new DriveClient({ mintToken, fetchFn });

    expect(await drive.accessToken()).toBe("tok-1");
    expect(await drive.accessToken()).toBe("tok-2");
  });

  it("re-mints once and retries after a 401 from Drive", async () => {
    let n = 0;
    const mintToken = vi.fn(async () => ({ accessToken: `tok-${++n}`, expiresAtMs: Date.now() + 3600_000 }));
    const { fetchFn, calls } = scriptedFetch([
      () => jsonRes({ error: "unauthorized" }, 401),
      () => jsonRes({ files: [] }),
    ]);
    const drive = new DriveClient({ mintToken, fetchFn });

    await drive.listSaviFiles();
    expect(mintToken).toHaveBeenCalledTimes(2);
    // Second attempt carried the fresh token.
    expect(calls[1].headers.authorization).toBe("Bearer tok-2");
  });
});

describe("ensureFolderPath", () => {
  it("finds existing segments and creates missing ones under the right parent", async () => {
    const { fetchFn, calls } = scriptedFetch([
      // segment "Learning": list finds it
      () => jsonRes({ files: [{ id: "folder-learning" }] }),
      // segment "Savi": list finds nothing
      () => jsonRes({ files: [] }),
      // segment "Savi": create returns a new id
      () => jsonRes({ id: "folder-savi" }),
    ]);
    const drive = new DriveClient({ mintToken: async () => freshToken(), fetchFn });

    const leaf = await drive.ensureFolderPath("Learning/Savi");
    expect(leaf).toBe("folder-savi");

    // The create nested "Savi" under the resolved "Learning" id.
    const createCall = calls.find((c) => c.method === "POST");
    expect(createCall).toBeDefined();
    const parents = JSON.parse(createCall!.body!).parents;
    expect(parents).toEqual(["folder-learning"]);
    // The "Learning" search was rooted at 'root'.
    expect(decodeURIComponent(calls[0].url)).toContain("'root' in parents");
  });
});

describe("listSaviFiles", () => {
  it("pages through results and coerces size to a number", async () => {
    const { fetchFn, calls } = scriptedFetch([
      () => jsonRes({ files: [{ id: "a", name: "a.m4a", size: "11" }], nextPageToken: "p2" }),
      () => jsonRes({ files: [{ id: "b", name: "b.m4a", size: "22" }] }),
    ]);
    const drive = new DriveClient({ mintToken: async () => freshToken(), fetchFn });

    const files = await drive.listSaviFiles();
    expect(files.map((f) => f.id)).toEqual(["a", "b"]);
    expect(files[0].size).toBe(11);
    expect(calls[1].url).toContain("pageToken=p2");
    // The query anchors on the schema-version appProperty (URLSearchParams
    // encodes spaces as '+', so normalize before matching).
    expect(decodeURIComponent(calls[0].url).replace(/\+/g, " ")).toContain(
      "key='saviV' and value='1'",
    );
    expect(decodeURIComponent(calls[0].url)).toContain("description");
  });
});

describe("resumableCreate", () => {
  it("initiates a session, PUTs the bytes to the Location URL, returns the id + md5", async () => {
    const sessionUrl = "https://www.googleapis.com/upload/drive/v3/files?upload_id=xyz";
    const { fetchFn, calls } = scriptedFetch([
      // resumable init → 200 with a Location header, no body needed
      () => new Response(null, { status: 200, headers: { location: sessionUrl } }),
      // byte PUT → the created file metadata
      () => jsonRes({ id: "file-1", md5Checksum: "abc123", size: "11" }),
    ]);
    const drive = new DriveClient({ mintToken: async () => freshToken(), fetchFn });

    const created = await drive.resumableCreate(new Uint8Array([1, 2, 3]), "audio/mp4", {
      name: "Ep1.m4a",
      parents: ["folder-savi"],
      appProperties: {
        saviV: "1",
        saviType: "audio",
        saviCaptureId: "netflix_81",
        saviEpisodeId: "Show/Ep1",
        saviLang: "ja",
      },
    });

    expect(created).toMatchObject({ id: "file-1", md5Checksum: "abc123", size: 11 });
    expect(calls[0].url).toContain("uploadType=resumable");
    expect(calls[1].url).toBe(sessionUrl);
    expect(calls[1].method).toBe("PUT");
  });

  it("throws when the resumable init returns no Location", async () => {
    const { fetchFn } = scriptedFetch([() => new Response(null, { status: 200 })]);
    const drive = new DriveClient({ mintToken: async () => freshToken(), fetchFn });
    await expect(
      drive.resumableCreate(new Uint8Array([1]), "audio/mp4", {
        name: "x",
        parents: ["p"],
        appProperties: {
          saviV: "1",
          saviType: "audio",
          saviCaptureId: "c",
          saviEpisodeId: "e",
          saviLang: "ja",
        },
      }),
    ).rejects.toThrow(/session/i);
  });
});

describe("folderExists", () => {
  it("is false for a trashed vault and for a 404", async () => {
    const trashed = new DriveClient({
      mintToken: async () => freshToken(),
      fetchFn: scriptedFetch([() => jsonRes({ trashed: true })]).fetchFn,
    });
    expect(await trashed.folderExists("f")).toBe(false);

    const gone = new DriveClient({
      mintToken: async () => freshToken(),
      fetchFn: scriptedFetch([() => new Response(null, { status: 404 })]).fetchFn,
    });
    expect(await gone.folderExists("f")).toBe(false);

    const live = new DriveClient({
      mintToken: async () => freshToken(),
      fetchFn: scriptedFetch([() => jsonRes({ trashed: false })]).fetchFn,
    });
    expect(await live.folderExists("f")).toBe(true);
  });
});

it('does not restore a token whose mint finished after sign-out',async()=>{
 let finish!:(value:MintedToken)=>void;
 const drive=new DriveClient({mintToken:()=>new Promise(resolve=>finish=resolve)});
 const pending=drive.accessToken();drive.clearToken();finish(freshToken());
 await expect(pending).rejects.toThrow('Account changed');
});
describe("DriveError classification", () => {
  it("keeps diagnostic codes but never exposes private Google messages", async () => {
    for (const reason of ["userRateLimitExceeded", "storageQuotaExceeded", "insufficientFilePermissions"]) {
      const error = await DriveError.fromResponse(jsonRes({ error: {
        message: "Private recording filename must not leak", errors: [{ reason }],
      } }, 403), "Drive upload");
      expect(error.reason).toBe(reason);
      expect(error.message).toContain(reason);
      expect(error.message).not.toContain("Private recording");
    }
  });

  it("rejects private text disguised as a diagnostic reason", async () => {
    const error = await DriveError.fromResponse(jsonRes({ error: {
      message: "private filename", errors: [{ reason: "private filename.mp4" }],
    } }, 403), "Drive upload");
    expect(error.reason).toBeNull();
    expect(error.message).toBe("Drive upload 403");
    expect(error.rateLimited).toBe(true);
  });

  const googleBody = (reason: string): Response =>
    ({
      status: 403,
      ok: false,
      json: async () => ({
        error: { message: `msg for ${reason}`, errors: [{ reason }] },
      }),
    }) as unknown as Response;

  it("a 403 with a throttling reason backs off", async () => {
    const { DriveError } = await import("./drive");
    const e = await DriveError.fromResponse(googleBody("userRateLimitExceeded"), "Drive upload");
    expect(e.rateLimited).toBe(true);
  });

  it("a 403 with a PERMANENT reason does not back off — retrying it forever is how sync uploaded nothing for three weeks", async () => {
    const { DriveError } = await import("./drive");
    const e = await DriveError.fromResponse(googleBody("propertyLengthLimitExceeded"), "Drive upload");
    expect(e.rateLimited).toBe(false);
    // The reason travels in the message, so the terminal names the bug.
    expect(e.message).toContain("propertyLengthLimitExceeded");
  });

  it("a 403 with an unreadable body stays conservative (backs off)", async () => {
    const { DriveError } = await import("./drive");
    const res = { status: 403, ok: false, json: async () => { throw new Error("html"); } } as unknown as Response;
    const e = await DriveError.fromResponse(res, "Drive upload");
    expect(e.rateLimited).toBe(true);
  });

  it("429 is always a rate limit; 500 never is", async () => {
    const { DriveError } = await import("./drive");
    expect(new DriveError(429, "x").rateLimited).toBe(true);
    expect(new DriveError(500, "x").rateLimited).toBe(false);
  });
});

it("does not send bytes after an account switch during upload initiation", async () => {
  const { fetchFn, calls } = scriptedFetch([
    () => {
      drive.clearToken();
      return new Response(null, { headers: { location: "https://test.invalid/session" } });
    },
    () => jsonRes({ id: "file" }),
  ]);
  const drive = new DriveClient({ mintToken: async () => freshToken(), fetchFn });
  await expect(drive.resumableUpdate("file", new Uint8Array([1]), "audio/mp4", {
    appProperties: {
      saviV: "1", saviType: "audio", saviCaptureId: "cap",
      saviEpisodeId: "ep", saviLang: "ja",
    },
  })).rejects.toThrow("Account changed");
  expect(calls.map(c => c.method)).toEqual(["PATCH"]);
});
