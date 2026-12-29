// DriveClient unit tests against a scripted fetch (vitest runs in node —
// Request/Response/Headers come from undici globals).
import { scriptedFetch, jsonRes, freshToken } from "./drive.testFixtures";
import { describe, expect, it, vi } from "vitest";
import {
  DriveClient,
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
