import { describe, expect, it, vi } from "vitest";
import {
  fragmentDriveAudio,
  isFragmentedMp4,
  isIndexedFragmentedMp4,
  startFragmentMigration,
  type FragmentMigrationDeps,
} from "./fragmentMigration";
import type { DriveFile } from "@savi/ui";

/** Minimal but STRUCTURALLY VALID MP4 headers — box sizes must match the bytes
 *  present, or the walker steps past everything and reports nonsense. */
function mp4(...boxes: string[]): Uint8Array {
  const out: number[] = [];
  for (const t of boxes) {
    out.push(0, 0, 0, 8, ...[...t].map((c) => c.charCodeAt(0)));
  }
  return new Uint8Array(out);
}
const PLAIN = mp4("ftyp", "free", "mdat", "moov");
/** The 0.29.0–0.76.5 format: fragmented, no index up front. */
const FRAG = mp4("ftyp", "moov", "moof", "mdat");
/** The current format (0.76.6). */
const INDEXED = mp4("ftyp", "moov", "sidx", "moof", "mdat");

function file(id: string, saviType: string): DriveFile {
  return {
    id,
    name: id,
    appProperties: { saviType, saviCaptureId: `cap-${id}` },
  } as DriveFile;
}

function deps(
  over: Partial<FragmentMigrationDeps> = {},
): FragmentMigrationDeps & {
  updates: Array<{ id: string; bytes: Uint8Array; metadata: unknown }>;
  marked: number[];
} {
  const updates: Array<{ id: string; bytes: Uint8Array; metadata: unknown }> =
    [];
  const marked: number[] = [];
  return {
    updates,
    marked,
    getDaemon: async () => ({ url: "http://127.0.0.1:4030", token: "t" }),
    drive: {
      getMedia: vi.fn(async () => new Response(PLAIN)),
      resumableUpdate: vi.fn(
        async (
          id: string,
          bytes: Uint8Array,
          _m: string,
          metadata: unknown,
        ) => {
          updates.push({ id, bytes, metadata });
          return {} as never;
        },
      ),
    } as never,
    files: async () => [file("a1", "audio")],
    fetchFn: vi.fn(async () => new Response(INDEXED)) as never,
    isDone: async () => false,
    markDone: async (at: number) => void marked.push(at),
    now: () => 1_700_000_000_000,
    ...over,
  } as never;
}

describe("isFragmentedMp4", () => {
  it("reads structure rather than guessing", () => {
    expect(isFragmentedMp4(FRAG)).toBe(true);
    expect(isFragmentedMp4(PLAIN)).toBe(false);
    expect(isFragmentedMp4(new Uint8Array())).toBe(false);
    // A zero-length box must TERMINATE the walk rather than spin forever on
    // bytes fetched from Drive. Same fixture as the daemon's Rust test: a
    // malformed box first, a `moof` after it that must never be reached.
    const bad = new Uint8Array([
      0,
      0,
      0,
      0,
      97,
      98,
      99,
      100, // size 0, "abcd"
      0,
      0,
      0,
      8,
      109,
      111,
      111,
      102, // "moof"
    ]);
    expect(isFragmentedMp4(bad)).toBe(false);
  });

  it("agrees with the daemon on a real header layout", () => {
    // ftyp(12 bytes, declared 12) then moof — the shape ffmpeg's +cmaf emits.
    const real = new Uint8Array([
      0,
      0,
      0,
      12,
      102,
      116,
      121,
      112,
      77,
      52,
      65,
      32, // ftyp "M4A "
      0,
      0,
      0,
      8,
      109,
      111,
      111,
      118, // moov
      0,
      0,
      0,
      8,
      109,
      111,
      111,
      102, // moof
    ]);
    expect(isFragmentedMp4(real)).toBe(true);
  });
});

describe("isIndexedFragmentedMp4", () => {
  it("wants a sidx before the first fragment", () => {
    expect(isIndexedFragmentedMp4(INDEXED)).toBe(true);
    expect(isIndexedFragmentedMp4(FRAG)).toBe(false);
    expect(isIndexedFragmentedMp4(PLAIN)).toBe(false);
    expect(isIndexedFragmentedMp4(mp4("ftyp", "moov", "moof", "sidx"))).toBe(
      false,
    );
    expect(isIndexedFragmentedMp4(new Uint8Array())).toBe(false);
  });
});

describe("fragmentDriveAudio", () => {
  it("converts audio in place, preserving appProperties", async () => {
    const d = deps();
    const r = await fragmentDriveAudio(d);
    expect(r).toMatchObject({
      converted: 1,
      alreadyCurrent: 0,
      failed: 0,
      completed: true,
    });
    // Same file id — losing it, or its appProperties, would orphan the episode
    // from the library far more damagingly than the old format ever cost.
    expect(d.updates[0].id).toBe("a1");
    expect(d.updates[0].metadata).toEqual({
      appProperties: { saviType: "audio", saviCaptureId: "cap-a1" },
    });
    expect(isIndexedFragmentedMp4(d.updates[0].bytes)).toBe(true);
    expect(d.marked).toEqual([1_700_000_000_000]);
  });

  it(
    "indexes files in the OLD fragmented " +
      "format — fragmented is no longer done",
    async () => {
      const d = deps({
        drive: {
          getMedia: async () => new Response(FRAG),
          resumableUpdate: vi.fn(async (id: string, bytes: Uint8Array) => {
            d.updates.push({ id, bytes, metadata: null });
            return {} as never;
          }),
        } as never,
      });
      const r = await fragmentDriveAudio(d);
      expect(r).toMatchObject({
        converted: 1,
        alreadyCurrent: 0,
        failed: 0,
        completed: true,
      });
      expect(isIndexedFragmentedMp4(d.updates[0].bytes)).toBe(true);
    },
  );

  it("skips files already current after reading only their head", async () => {
    const getMedia = vi.fn(async () => new Response(INDEXED));
    const d = deps({ drive: { getMedia, resumableUpdate: vi.fn() } as never });
    const r = await fragmentDriveAudio(d);
    expect(r).toMatchObject({
      converted: 0,
      alreadyCurrent: 1,
      failed: 0,
      completed: true,
    });
    expect(d.updates).toEqual([]);
    // One ranged read, never the whole episode.
    expect(getMedia).toHaveBeenCalledTimes(1);
    expect(getMedia).toHaveBeenCalledWith("a1", "bytes=0-8191");
  });

  it("only touches streamed kinds", async () => {
    // Sidecars and subtitles are JSON/text; sending them to ffmpeg would fail
    // and, worse, uploading the result would corrupt the episode.
    const d = deps({
      files: async () => [file("s1", "sidecar"), file("t1", "subtitles")],
    });
    const r = await fragmentDriveAudio(d);
    expect(r).toMatchObject({ converted: 0, alreadyCurrent: 0, failed: 0 });
    expect(d.updates).toEqual([]);
  });

  it("never marks done when a file failed", async () => {
    // The stamp is what stops the migration re-running. Setting it after a
    // partial pass would make the failure permanent and invisible.
    const d = deps({
      fetchFn: (async () => new Response("nope", { status: 500 })) as never,
    });
    const r = await fragmentDriveAudio(d);
    expect(r).toMatchObject({ converted: 0, failed: 1, completed: false });
    expect(d.marked).toEqual([]);
    expect(d.updates).toEqual([]);
  });

  it(
    "refuses to upload audio the daemon did " +
      "not actually bring to the current format",
    async () => {
      // Otherwise a silently-inert step produces a clean run that stamps itself
      // done, and the migration can never be retried. An OLD daemon (0.76.5)
      // returns fragmented-but-unindexed audio: that must count as a failure.
      for (const returned of [PLAIN, FRAG]) {
        const d = deps({
          fetchFn: (async () => new Response(returned)) as never,
        });
        const r = await fragmentDriveAudio(d);
        expect(r).toMatchObject({ converted: 0, failed: 1, completed: false });
        expect(d.updates).toEqual([]);
      }
    },
  );

  it(
    "keeps going after one bad file, " + "so one dud cannot block the rest",
    async () => {
      const d = deps({
        files: async () => [file("a1", "audio"), file("a2", "audio")],
        drive: {
          getMedia: async (id: string) =>
            id === "a1"
              ? new Response("x", { status: 404 })
              : new Response(PLAIN),
          resumableUpdate: vi.fn(async (id: string) => {
            d.updates.push({ id, bytes: INDEXED, metadata: null });
            return {} as never;
          }),
        } as never,
      });
      const r = await fragmentDriveAudio(d);
      expect(r).toMatchObject({ converted: 1, failed: 1, completed: false });
      expect(d.updates.map((u) => u.id)).toEqual(["a2"]);
    },
  );
});

describe("the episode's trip to the daemon", () => {
  // The Tauri HTTP plugin sends a request body to Rust as a JSON array of
  // numbers; a whole episode through it froze the webview at 1.8 GB. The
  // daemon call takes the webview's own fetch, and the plugin only when that
  // fails before a response.

  it("sends the bytes on the bulk fetch, not the plugin", async () => {
    const bulk = vi.fn(async () => new Response(INDEXED));
    const d = deps({ bulkFetchFn: bulk as never });
    const r = await fragmentDriveAudio(d);
    expect(r.converted).toBe(1);
    expect(bulk).toHaveBeenCalledOnce();
    const [url, init] = bulk.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("http://127.0.0.1:4030/v2/audio/fragment");
    expect(init.headers).toMatchObject({ Authorization: "Bearer t" });
    expect(d.fetchFn).not.toHaveBeenCalled();
  });

  it("falls back to the plugin when the bulk fetch is refused", async () => {
    // A TypeError is fetch's "no response at all" (CORS, an untrusted TLS
    // certificate): the daemon never saw the request, so resend it.
    const bulk = vi.fn(async () => {
      throw new TypeError("Load failed");
    });
    const d = deps({ bulkFetchFn: bulk as never });
    const r = await fragmentDriveAudio(d);
    expect(r).toMatchObject({ converted: 1, failed: 0 });
    expect(d.fetchFn).toHaveBeenCalledOnce();
  });

  it("does not resend a request the daemon answered", async () => {
    // A 500 is the daemon's answer, not a transport failure: sending the
    // same bytes the slow way would only fail again, slower.
    const bulk = vi.fn(async () => new Response("no", { status: 500 }));
    const d = deps({ bulkFetchFn: bulk as never });
    const r = await fragmentDriveAudio(d);
    expect(r).toMatchObject({ converted: 0, failed: 1 });
    expect(d.fetchFn).not.toHaveBeenCalled();
  });
});

describe("startFragmentMigration status reporting", () => {
  it("reports a completed pass so the user can see it happened", async () => {
    // The gap this closes: the flag lived in a cloud settings row and the only
    // other evidence was a console line that did not print when every file was
    // already fragmented. A migration you cannot observe is one you cannot
    // trust ran at all.
    const d = deps();
    const r = await fragmentDriveAudio(d);
    expect(r.completed).toBe(true);
    // The status the drawer reads mirrors the STAMP exactly — "done" is only
    // ever claimed when the flag that prevents a re-run was actually written.
    expect(d.marked).toHaveLength(1);
  });

  it("does not claim completion when files remain", async () => {
    const d = deps({
      fetchFn: (async () => new Response("x", { status: 500 })) as never,
    });
    const r = await fragmentDriveAudio(d);
    expect(r.completed).toBe(false);
    expect(r.failed).toBe(1);
    expect(d.marked).toEqual([]);
  });
});

describe("startFragmentMigration gating", () => {
  it(
    "does nothing but report done when " +
      "this Drive's pass already completed",
    async () => {
      vi.useFakeTimers();
      const ui = await import("@savi/ui");
      vi.spyOn(ui, "getAudioSync").mockReturnValue({
        enabled: true,
        vaultPath: "Savi",
        vaultFolderId: "F",
        fragmentMigratedAtMs: null,
      });
      Object.defineProperty(ui.api, "token", {
        value: "t",
        configurable: true,
      });
      const status = vi.spyOn(ui, "setDriveSyncStatus");
      const d = deps({ isDone: async () => true });
      const stop = startFragmentMigration(d);
      await vi.advanceTimersByTimeAsync(20_000);
      expect(d.drive.getMedia).not.toHaveBeenCalled();
      expect(status).toHaveBeenCalledWith({ fragmentMigration: "done" });
      stop();
      vi.useRealTimers();
    },
  );
});

it("never stamps the next vault after a late file check", async () => {
  let active = true;
  const d = deps({
    drive: {
      getMedia: async () => {
        active = false;
        return new Response(INDEXED);
      },
      resumableUpdate: vi.fn(),
    } as never,
  });
  const result = await fragmentDriveAudio(d, () => active);
  expect(result.completed).toBe(false);
  expect(d.marked).toEqual([]);
});
