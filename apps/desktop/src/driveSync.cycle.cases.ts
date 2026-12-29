import {
  FakeDrive,
  daemonFetch,
  manifest,
  deps,
  res,
  bytesRes,
  bytesFor,
} from "./driveSync.testFixtures";
import { describe, expect, it, vi } from "vitest";
import { driveSyncCycle } from "./driveSync";
import { DriveError } from "@savi/ui";

it(
  "fits Japanese metadata into " + "Drive's UTF-8 key-plus-value limit",
  async () => {
    const title = "長い日本語の番組タイトル🎧".repeat(10);
    const id = `番組/${title}`;
    const drive = new FakeDrive();
    const { fetchFn } = daemonFetch({
      episodes: [
        { id, title, show: title, lang: "ja", lineCount: 5, durationMs: 60000 },
      ],
      manifests: { [id]: manifest({ episodeId: id, title, captureId: null }) },
    });
    const result = await driveSyncCycle(deps({ drive, fetchFn }));
    expect(result.uploaded).toBe(4);
    for (const file of drive.created)
      for (const [key, value] of Object.entries(file.props)) {
        expect(
          new TextEncoder().encode(key + value).length,
          key,
        ).toBeLessThanOrEqual(124);
        expect(value).not.toContain("\uFFFD");
      }
  },
);

it("defers a recording replaced after the episode list was read", async () => {
  const drive = new FakeDrive();
  const { fetchFn, calls } = daemonFetch({
    manifests: { "Show/Ep1": manifest({ captureId: "replacement" }) },
  });
  const result = await driveSyncCycle(deps({ drive, fetchFn }));
  expect(result.waiting).toBe(1);
  expect(drive.created).toHaveLength(0);
  expect(calls.some((call) => call.method === "DELETE")).toBe(false);
});

it(
  "keeps a previous account's recording " +
    "and legacy recordings out of a fresh cycle",
  async () => {
    const alice = new FakeDrive();
    const bob = new FakeDrive();
    const { fetchFn, calls } = daemonFetch({});
    let owner: string | null = "alice";
    const readManifest: typeof fetch = async (input, init) => {
      if (!String(input).endsWith("/sync-manifest"))
        return fetchFn(input, init);
      const account = new Headers(init?.headers).get("x-savi-account");
      return res({
        ...manifest(),
        driveSyncEligible: !!owner && account === owner,
      });
    };
    await driveSyncCycle(
      deps({ drive: bob, fetchFn: readManifest, cloudToken: () => "bob" }),
    );
    expect(bob.created).toEqual([]);
    expect(calls.some(({ method }) => method === "DELETE")).toBe(false);
    owner = null;
    await driveSyncCycle(
      deps({ drive: bob, fetchFn: readManifest, cloudToken: () => "bob" }),
    );
    expect(bob.created).toEqual([]);
    expect(calls.some(({ method }) => method === "DELETE")).toBe(false);
    owner = "alice";
    const result = await driveSyncCycle(
      deps({ drive: alice, fetchFn: readManifest, cloudToken: () => "alice" }),
    );
    expect(result.deleted).toBe(1);
    expect(alice.created).toHaveLength(4);
  },
);

it(
  "checks same-size recaptured bytes " +
    "before updating an existing Drive file",
  async () => {
    const drive = new FakeDrive({
      list: [
        {
          id: "existing",
          name: "episode",
          md5Checksum: "old",
          appProperties: {
            saviCaptureId: "netflix_81",
            saviType: "audio",
          },
        },
      ],
    });
    const { fetchFn, calls } = daemonFetch({});
    const recaptured: typeof fetch = async (input, init) => {
      if (
        String(input).endsWith("/audio") &&
        !String(input).endsWith("/recap/audio")
      ) {
        return bytesRes(new Uint8Array(bytesFor("audio").length).fill(7));
      }
      return fetchFn(input, init);
    };
    const result = await driveSyncCycle(deps({ drive, fetchFn: recaptured }));
    expect(result.failed).toBe(1);
    expect(drive.updated).not.toContain("existing");
    expect(drive.created.some((file) => file.props.saviType === "audio")).toBe(
      false,
    );
    expect(calls.some(({ method }) => method === "DELETE")).toBe(false);
  },
);

it.each(["permissions", "verification"])(
  "keeps failed recordings but continues after %s errors",
  async (failure) => {
    const drive = new FakeDrive();
    const create = drive.resumableCreate.bind(drive);
    const spy = vi.spyOn(drive, "resumableCreate");
    if (failure === "permissions") {
      spy.mockRejectedValueOnce(
        new DriveError(403, "Drive upload 403", "insufficientFilePermissions"),
      );
    } else {
      spy.mockImplementationOnce(async (...args) => ({
        ...(await create(...args)),
        md5Checksum: "corrupt",
      }));
    }
    const episodes = ["Bad/Ep1", "Good/Ep1"].map((id) => ({
      id,
      title: "Ep1",
      lang: "ja",
      lineCount: 5,
      durationMs: 60000,
    }));
    const { fetchFn, calls } = daemonFetch({ episodes });
    const result = await driveSyncCycle(deps({ drive, fetchFn }));
    expect(result.rateLimited).toBe(false);
    expect(result.failed).toBe(1);
    expect(result.uploaded).toBe(4);
    expect(result.note).toContain(
      failure === "permissions"
        ? "insufficientFilePermissions"
        : "Drive verification failed",
    );
    expect(
      calls.filter((c) => c.method === "DELETE").map((c) => c.url),
    ).toEqual([
      "http://localhost:4670/v2/episodes/Good%2FEp1" + "/sync-manifest",
    ]);
  },
);

describe("driveSyncCycle gates", () => {
  it("no-ops when signed out — never touches the daemon or Drive", async () => {
    const fetchFn = vi.fn(async () => res({})) as unknown as typeof fetch;
    const drive = new FakeDrive();
    const r = await driveSyncCycle(
      deps({ cloudToken: () => null, fetchFn, drive }),
    );
    expect(r.uploaded).toBe(0);
    expect(fetchFn).not.toHaveBeenCalled();
    expect(drive.created).toHaveLength(0);
  });

  it("no-ops when sync is disabled (same path as offline)", async () => {
    const fetchFn = vi.fn(async () => res({})) as unknown as typeof fetch;
    const r = await driveSyncCycle(
      deps({
        settings: () => ({
          enabled: false,
          vaultPath: "Savi",
          vaultFolderId: "v",
        }),
        fetchFn,
      }),
    );
    expect(r.uploaded).toBe(0);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("stops with a note when the vault folder is trashed", async () => {
    const drive = new FakeDrive({ folderExists: false });
    const r = await driveSyncCycle(deps({ drive }));
    expect(r.uploaded).toBe(0);
    expect(r.note).toMatch(/trash/i);
    expect(drive.created).toHaveLength(0);
  });
});
