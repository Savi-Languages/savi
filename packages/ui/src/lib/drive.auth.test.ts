import { scriptedFetch, jsonRes, freshToken } from "./drive.testFixtures";
import { describe, expect, it, vi } from "vitest";
import { DriveClient, DriveError, type MintedToken } from "./drive";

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
