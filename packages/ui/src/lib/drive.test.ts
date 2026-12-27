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

it("only looks for the selected show and missing sidecars", async () => {
  const { fetchFn, calls } = scriptedFetch([
    () =>
      jsonRes({
        files: [
          {
            id: "file",
            appProperties: { saviType: "audio", saviCaptureId: "c" },
          },
        ],
      }),
    () => jsonRes({ files: [] }),
  ]);
  const client = new DriveClient({
    mintToken: async () => freshToken(),
    fetchFn,
  });
  await client.listShowFiles("show", "Ren's", ["folder"], []);
  const queries = calls.map((c) => new URL(c.url).searchParams.get("q"));
  expect(queries).toHaveLength(2);
  expect(queries[0]).toContain("saviShowId");
  expect(queries[0]).toContain("Ren\\'s");
  expect(queries[0]).toContain("'folder' in parents");
  expect(queries[1]).toContain("saviCaptureId");
  expect(queries.every((q) => q?.includes("trashed = false"))).toBe(true);
});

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

function jsonRes(
  body: unknown,
  status = 200,
  headers: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

const freshToken = (): MintedToken => ({
  accessToken: "tok-1",
  expiresAtMs: Date.now() + 3600_000,
});

describe("DriveClient session scope", () => {
  it("stops a 401 retry after switching accounts", async () => {
    let current = true;
    const { fetchFn, calls } = scriptedFetch([
      () => {
        current = false;
        return jsonRes({}, 401);
      },
    ]);
    const mintToken = vi.fn(async () => freshToken());
    const scoped = new DriveClient({ mintToken, fetchFn }).forSession(() => {
      if (!current) throw Error("session changed");
    });

    await expect(
      scoped.updateMetadata("account-a-file", { description: "x" }),
    ).rejects.toThrow("session changed");
    expect(mintToken).toHaveBeenCalledOnce();
    expect(calls.map((call) => call.headers.authorization)).toEqual([
      "Bearer tok-1",
    ]);
  });

  it("drops a late mint before it reaches Drive or the cache", async () => {
    let current = true;
    let finishMint!: (token: MintedToken) => void;
    const mintToken = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<MintedToken>((resolve) => {
            finishMint = resolve;
          }),
      )
      .mockResolvedValueOnce({
        ...freshToken(),
        accessToken: "account-b-token",
      });
    const { fetchFn, calls } = scriptedFetch([() => jsonRes({})]);
    const drive = new DriveClient({ mintToken, fetchFn });
    const scoped = drive.forSession(() => {
      if (!current) throw Error("session changed");
    });

    const pending = scoped.updateMetadata("account-a-file", {
      description: "x",
    });
    current = false;
    finishMint(freshToken());
    await expect(pending).rejects.toThrow("session changed");
    expect(calls).toHaveLength(0);
    expect(await drive.accessToken()).toBe("account-b-token");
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
    const mintToken = vi.fn(async () => ({
      accessToken: `tok-${++n}`,
      expiresAtMs: Date.now() + 3600_000,
    }));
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
  it(
    "finds existing segments and creates missing ones under the right " +
      "parent",
    async () => {
      const { fetchFn, calls } = scriptedFetch([
        // segment "Learning": list finds it
        () => jsonRes({ files: [{ id: "folder-learning" }] }),
        // segment "Savi": list finds nothing
        () => jsonRes({ files: [] }),
        // segment "Savi": create returns a new id
        () => jsonRes({ id: "folder-savi" }),
      ]);
      const drive = new DriveClient({
        mintToken: async () => freshToken(),
        fetchFn,
      });

      const leaf = await drive.ensureFolderPath("Learning/Savi");
      expect(leaf).toBe("folder-savi");

      // The create nested "Savi" under the resolved "Learning" id.
      const createCall = calls.find((c) => c.method === "POST");
      expect(createCall).toBeDefined();
      const parents = JSON.parse(createCall!.body!).parents;
      expect(parents).toEqual(["folder-learning"]);
      // The "Learning" search was rooted at 'root'.
      expect(decodeURIComponent(calls[0].url)).toContain("'root' in parents");
    },
  );
});

describe("listSaviFiles", () => {
  it("pages through results and coerces size to a number", async () => {
    const { fetchFn, calls } = scriptedFetch([
      () =>
        jsonRes({
          files: [{ id: "a", name: "a.m4a", size: "11" }],
          nextPageToken: "p2",
        }),
      () => jsonRes({ files: [{ id: "b", name: "b.m4a", size: "22" }] }),
    ]);
    const drive = new DriveClient({
      mintToken: async () => freshToken(),
      fetchFn,
    });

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
    // The largest page Drive allows: each episode is several files, and every
    // page is a sequential round trip the "Opening episode…" screen waits on.
    expect(new URL(calls[0].url).searchParams.get("pageSize")).toBe("1000");
  });
});

describe("resumableCreate", () => {
  it(
    "initiates a session, PUTs the bytes to the Location URL, returns the " +
      "id + md5",
    async () => {
      const sessionUrl =
        "https://www.googleapis.com/upload/drive/v3/files?upload_id=xyz";
      const { fetchFn, calls } = scriptedFetch([
        // resumable init → 200 with a Location header, no body needed
        () =>
          new Response(null, {
            status: 200,
            headers: { location: sessionUrl },
          }),
        // byte PUT → the created file metadata
        () => jsonRes({ id: "file-1", md5Checksum: "abc123", size: "11" }),
      ]);
      const drive = new DriveClient({
        mintToken: async () => freshToken(),
        fetchFn,
      });

      const created = await drive.resumableCreate(
        new Uint8Array([1, 2, 3]),
        "audio/mp4",
        {
          name: "Ep1.m4a",
          parents: ["folder-savi"],
          appProperties: {
            saviV: "1",
            saviType: "audio",
            saviCaptureId: "netflix_81",
            saviEpisodeId: "Show/Ep1",
            saviLang: "ja",
          },
        },
      );

      expect(created).toMatchObject({
        id: "file-1",
        md5Checksum: "abc123",
        size: 11,
      });
      expect(calls[0].url).toContain("uploadType=resumable");
      expect(calls[1].url).toBe(sessionUrl);
      expect(calls[1].method).toBe("PUT");
    },
  );

  it("throws when the resumable init returns no Location", async () => {
    const { fetchFn } = scriptedFetch([
      () => new Response(null, { status: 200 }),
    ]);
    const drive = new DriveClient({
      mintToken: async () => freshToken(),
      fetchFn,
    });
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
      fetchFn: scriptedFetch([() => new Response(null, { status: 404 })])
        .fetchFn,
    });
    expect(await gone.folderExists("f")).toBe(false);

    const live = new DriveClient({
      mintToken: async () => freshToken(),
      fetchFn: scriptedFetch([() => jsonRes({ trashed: false })]).fetchFn,
    });
    expect(await live.folderExists("f")).toBe(true);
  });
});

it("does not restore a token whose mint finished after sign-out", async () => {
  let finish!: (value: MintedToken) => void;
  const mintToken = vi.fn(async () => ({
    ...freshToken(),
    accessToken: "new-session",
  }));
  mintToken.mockImplementationOnce(() => new Promise((r) => (finish = r)));
  const drive = new DriveClient({ mintToken });
  const pending = drive.accessToken();
  drive.clearToken();
  finish(freshToken());
  await expect(pending).rejects.toThrow("Drive session changed");
  // No replacement was cached when the stale mint finished.
  expect(await drive.accessToken()).toBe("new-session");
  expect(mintToken).toHaveBeenCalledTimes(2);
});
describe("DriveError classification", () => {
  it(
    "keeps diagnostic codes but never " + "exposes private Google messages",
    async () => {
      for (const reason of [
        "userRateLimitExceeded",
        "storageQuotaExceeded",
        "insufficientFilePermissions",
      ]) {
        const error = await DriveError.fromResponse(
          jsonRes(
            {
              error: {
                message: "Private recording filename must not leak",
                errors: [{ reason }],
              },
            },
            403,
          ),
          "Drive upload",
        );
        expect(error.reason).toBe(reason);
        expect(error.message).toContain(reason);
        expect(error.message).not.toContain("Private recording");
      }
    },
  );

  it("rejects private text disguised as a diagnostic reason", async () => {
    const error = await DriveError.fromResponse(
      jsonRes(
        {
          error: {
            message: "private filename",
            errors: [{ reason: "private filename.mp4" }],
          },
        },
        403,
      ),
      "Drive upload",
    );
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
    const e = await DriveError.fromResponse(
      googleBody("userRateLimitExceeded"),
      "Drive upload",
    );
    expect(e.rateLimited).toBe(true);
  });

  it(
    "a 403 with a PERMANENT reason does not back off — retrying it forever " +
      "is how sync uploaded nothing for three weeks",
    async () => {
      const { DriveError } = await import("./drive");
      const e = await DriveError.fromResponse(
        googleBody("propertyLengthLimitExceeded"),
        "Drive upload",
      );
      expect(e.rateLimited).toBe(false);
      // The reason travels in the message, so the terminal names the bug.
      expect(e.message).toContain("propertyLengthLimitExceeded");
    },
  );

  it(
    "a 403 with an unreadable body " + "stays conservative (backs off)",
    async () => {
      const { DriveError } = await import("./drive");
      const res = {
        status: 403,
        ok: false,
        json: async () => {
          throw new Error("html");
        },
      } as unknown as Response;
      const e = await DriveError.fromResponse(res, "Drive upload");
      expect(e.rateLimited).toBe(true);
    },
  );

  it("429 is always a rate limit; 500 never is", async () => {
    const { DriveError } = await import("./drive");
    expect(new DriveError(429, "x").rateLimited).toBe(true);
    expect(new DriveError(500, "x").rateLimited).toBe(false);
  });
});

describe("single-episode lookups (restored episode links)", () => {
  it("getFileMeta reads one file's properties by id", async () => {
    const { fetchFn, calls } = scriptedFetch([
      () =>
        jsonRes({
          id: "f1",
          name: "a.m4a",
          appProperties: { saviCaptureId: "cap" },
        }),
    ]);
    const drive = new DriveClient({
      mintToken: async () => freshToken(),
      fetchFn,
    });
    const meta = await drive.getFileMeta("f1");
    expect(meta.appProperties?.saviCaptureId).toBe("cap");
    expect(calls[0].url).toContain("/files/f1?");
    expect(decodeURIComponent(calls[0].url)).toContain("appProperties");
    expect(decodeURIComponent(calls[0].url)).toContain("trashed");
  });

  it(
    "listCaptureFiles asks for one capture's files only, " +
      "with the value escaped",
    async () => {
      const { fetchFn, calls } = scriptedFetch([
        () => jsonRes({ files: [{ id: "a" }, { id: "b" }] }),
      ]);
      const drive = new DriveClient({
        mintToken: async () => freshToken(),
        fetchFn,
      });
      const files = await drive.listCaptureFiles("it's\\odd");
      expect(files.map((f) => f.id)).toEqual(["a", "b"]);
      const q = new URL(calls[0].url).searchParams.get("q")!;
      expect(q).toContain("key='saviV' and value='1'");
      expect(q).toContain("key='saviCaptureId' and value='it\\'s\\\\odd'");
      expect(q).toContain("trashed = false");
    },
  );
});

describe("uploads on a separate fetch (desktop)", () => {
  // Desktop routes Drive through the Tauri HTTP plugin, which sends a request
  // body as a JSON array of numbers; a whole episode froze the webview. So
  // uploads take the webview's own fetch, and fall back only when it cannot
  // even open a session — before a byte has been sent.
  const sessionUrl = "https://upload.example/session-1";
  const meta = { appProperties: { saviV: "1" } as never };
  const bytes = new Uint8Array([1, 2, 3]);

  function fetches(opts: { location?: boolean; initThrows?: boolean } = {}) {
    const uploaded = new Response(JSON.stringify({ id: "f1", size: "3" }), {
      status: 200,
    });
    const page = vi.fn(async (_url: unknown, init?: RequestInit) => {
      if (init?.method === "PUT") return uploaded.clone();
      if (opts.initThrows) throw new TypeError("Load failed");
      return new Response(null, {
        status: 200,
        headers: opts.location === false ? {} : { location: sessionUrl },
      });
    });
    const plugin = vi.fn(async (_url: unknown, init?: RequestInit) =>
      init?.method === "PUT"
        ? uploaded.clone()
        : new Response(null, {
            status: 200,
            headers: { location: sessionUrl },
          }),
    );
    const drive = new DriveClient({
      mintToken: async () => freshToken(),
      fetchFn: plugin as unknown as typeof fetch,
    });
    drive.setUploadFetchFn(page as unknown as typeof fetch);
    return { drive, page, plugin };
  }

  it("sends the session start and the bytes on the upload fetch", async () => {
    const { drive, page, plugin } = fetches();
    const file = await drive.resumableUpdate("f1", bytes, "audio/mp4", meta);
    expect(file.size).toBe(3);
    expect(page.mock.calls.map((c) => c[1]?.method)).toEqual(["PATCH", "PUT"]);
    expect(page.mock.calls[1][0]).toBe(sessionUrl);
    expect(plugin).not.toHaveBeenCalled();
  });

  it("falls back whole when CORS hides the session URL", async () => {
    // A 200 with no readable Location: the session exists, the page just
    // cannot see it. Nothing was uploaded, so starting over is safe.
    const { drive, page, plugin } = fetches({ location: false });
    await drive.resumableCreate(bytes, "audio/mp4", {
      name: "a.m4a",
      parents: ["p"],
      ...meta,
    });
    expect(page.mock.calls.map((c) => c[1]?.method)).toEqual(["POST"]);
    expect(plugin.mock.calls.map((c) => c[1]?.method)).toEqual(["POST", "PUT"]);
  });

  it("falls back whole when the upload fetch cannot connect", async () => {
    const { drive, plugin } = fetches({ initThrows: true });
    await drive.resumableUpdate("f1", bytes, "audio/mp4", meta);
    expect(plugin.mock.calls.map((c) => c[1]?.method)).toEqual([
      "PATCH",
      "PUT",
    ]);
  });

  it("never retries the bytes elsewhere once a session is open", async () => {
    // The PUT may have landed: resending it on another fetch could create
    // the file twice.
    const { drive, page, plugin } = fetches();
    page.mockImplementation(async (_url: unknown, init?: RequestInit) => {
      if (init?.method === "PUT") throw new TypeError("network down");
      return new Response(null, {
        status: 200,
        headers: { location: sessionUrl },
      });
    });
    await expect(
      drive.resumableUpdate("f1", bytes, "audio/mp4", meta),
    ).rejects.toThrow("network down");
    expect(plugin).not.toHaveBeenCalled();
  });

  it("uses the one fetch when no upload fetch is set (web)", async () => {
    const { drive, page, plugin } = fetches();
    drive.setUploadFetchFn(null);
    await drive.resumableUpdate("f1", bytes, "audio/mp4", meta);
    expect(page).not.toHaveBeenCalled();
    expect(plugin).toHaveBeenCalledTimes(2);
  });
});

it("does not reuse a late token minted before sign-out", async () => {
  let resolve!: (value: MintedToken) => void;
  const mintToken = vi.fn(async () => ({
    accessToken: "bob",
    expiresAtMs: Date.now() + 900_000,
  }));
  mintToken.mockImplementationOnce(() => new Promise((r) => (resolve = r)));
  const drive = new DriveClient({ mintToken });
  const stale = drive.accessToken();
  drive.clearToken();
  expect(await drive.accessToken()).toBe("bob");
  resolve({ accessToken: "alice", expiresAtMs: Date.now() + 900_000 });
  await expect(stale).rejects.toThrow("Drive session changed");
  expect(await drive.accessToken()).toBe("bob");
  expect(mintToken).toHaveBeenCalledTimes(2);
});

it(
  "shares a forced token renewal without " +
    "invalidating parallel media requests",
  async () => {
    let finish!: (token: MintedToken) => void;
    const mintToken = vi
      .fn<() => Promise<MintedToken>>()
      .mockResolvedValueOnce({
        accessToken: "initial",
        expiresAtMs: Date.now() + 900_000,
      })
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      );
    const drive = new DriveClient({ mintToken });
    expect(await drive.accessToken()).toBe("initial");
    const first = drive.renewAccessToken();
    const second = drive.renewAccessToken();
    finish({ accessToken: "renewed", expiresAtMs: Date.now() + 900_000 });
    expect(await Promise.all([first, second])).toEqual(["renewed", "renewed"]);
    expect(mintToken).toHaveBeenCalledTimes(2);
  },
);
describe("recording folder preview", () => {
  it.each([
    [true, "available"],
    [false, "readonly"],
    [undefined, "unknown"],
  ] as const)(
    "checks permissions without writing (%s)",
    async (canAddChildren, expected) => {
      const { fetchFn, calls } = scriptedFetch([
        () =>
          jsonRes({ files: [{ id: "a", capabilities: { canAddChildren } }] }),
      ]);
      const drive = new DriveClient({
        mintToken: async () => freshToken(),
        fetchFn,
      });
      expect(await drive.checkFolderPath("Soak")).toBe(expected);
      expect(calls.map((call) => call.method)).toEqual(["GET"]);
    },
  );
  it("leaves missing child folders untouched", async () => {
    const { fetchFn, calls } = scriptedFetch([
      () => jsonRes({ files: [{ id: "a" }] }),
      () => jsonRes({ files: [] }),
    ]);
    const drive = new DriveClient({
      mintToken: async () => freshToken(),
      fetchFn,
    });
    expect(await drive.checkFolderPath("Soak/Lessons")).toBe("missing");
    expect(calls.map((call) => call.method)).toEqual(["GET", "GET"]);
    expect(decodeURIComponent(calls[1].url)).toContain("'a' in parents");
  });
});
