import { scriptedFetch, jsonRes, freshToken } from "./drive.testFixtures";
import { describe, expect, it, vi } from "vitest";
import { DriveClient } from "./drive";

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
