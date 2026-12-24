import { describe, expect, it } from "vitest";
import {
  EpisodeAudioCache,
  fetchClip,
  loadClip,
  readEpisodeAudioMeta,
  type RangeFetcher,
} from "./clipPlayback";
import { createDriveAudioProxy } from "./driveProxy";
import {
  REAL_FILE_SIZE,
  REAL_INIT,
  REAL_MFRA,
  REAL_MFRA_OFFSET,
} from "./__fixtures__/realFragmentedMp4";

/** The real episode's init + index around zeroed audio; `extra` bytes longer
 *  after the background migration inserted its `sidx` (cf. clipPlayback.test).
 */
function episodeFile(extra = 0): Uint8Array {
  const f = new Uint8Array(REAL_FILE_SIZE + extra);
  f.set(REAL_INIT, 0);
  f.set([0, 0, 0, 8, 0x6d, 0x6f, 0x6f, 0x66], REAL_INIT.byteLength);
  // Mark the audio so a slice of the wrong file is distinguishable.
  for (let i = REAL_INIT.byteLength + 8; i < REAL_MFRA_OFFSET + extra; i++)
    f[i] = (i + extra) % 251;
  f.set(REAL_MFRA, REAL_MFRA_OFFSET + extra);
  return f;
}

/**
 * A stand-in for googleapis: one file id whose bytes the test can replace, as
 * the desktop's Drive pass does. Like the real cross-origin response, the media
 * answer carries NO readable Content-Range — the proxy must state the total
 * from its own size lookup.
 */
function fakeDrive(first: Uint8Array) {
  let file = first;
  const log: string[] = [];
  let failSize = false;
  const driveFetch = async (
    url: string,
    headers: Record<string, string>,
    _client: string,
    signal?: AbortSignal,
  ) => {
    if (url.endsWith("?fields=size")) {
      log.push("size");
      if (failSize) return new Response("boom", { status: 503 });
      return Response.json({ size: String(file.byteLength) });
    }
    log.push(`media ${headers.range ?? "full"}`);
    await new Promise((r) => setTimeout(r, 1));
    if (signal?.aborted) throw new DOMException("aborted", "AbortError");
    const m = /^bytes=(\d+)-(\d+)$/.exec(headers.range ?? "");
    if (!m) return new Response(file.slice(), { status: 200 });
    return new Response(file.slice(Number(m[1]), Number(m[2]) + 1), {
      status: 206,
    });
  };
  return {
    driveFetch,
    log,
    replace: (next: Uint8Array) => (file = next),
    failSizeLookups: () => (failSize = true),
  };
}

function proxyOver(drive: ReturnType<typeof fakeDrive>, token = true) {
  return createDriveAudioProxy({
    driveFetch: drive.driveFetch,
    hasToken: async () => token,
  });
}

/** What the page's `episodeRangeFetcher` does with a /drive-audio answer. */
function rangeFetcherOver(
  proxy: ReturnType<typeof createDriveAudioProxy>,
): RangeFetcher {
  return async (start, end) => {
    const res = await proxy.serve(
      new Request("https://app.test/drive-audio/f1", {
        headers: { range: `bytes=${start}-${end}` },
      }),
      "f1",
      "client",
    );
    if (!res.ok) throw new Error(`episode audio ${res.status}`);
    const total = Number(res.headers.get("content-range")!.split("/")[1]);
    return { bytes: new Uint8Array(await res.arrayBuffer()), totalSize: total };
  };
}

describe(
  "drive-audio proxy: a file replaced " + "under the same id (PR #84 review)",
  () => {
    it(
      "a warm worker and a warm clip index still notice the replacement, " +
        "re-probe, and slice the NEW file",
      async () => {
        const drive = fakeDrive(episodeFile());
        const proxy = proxyOver(drive); // one worker, alive throughout
        const fetchRange = rangeFetcherOver(proxy);
        const index = new EpisodeAudioCache();

        // Warm both: the worker has seen the size, the page has the index.
        expect(
          await loadClip(index, "ep", fetchRange, 60_000, 63_000),
        ).not.toBeNull();

        const migrated = episodeFile(220);
        drive.replace(migrated);
        const clip = await loadClip(index, "ep", fetchRange, 120_000, 123_000);

        // The bytes are the ones the NEW file's index points at — not the old
        // index's offsets into the new file, which decode to an empty buffer.
        const direct: RangeFetcher = async (s, e) => ({
          bytes: migrated.subarray(s, e + 1),
          totalSize: migrated.byteLength,
        });
        const expected = await fetchClip(
          (await readEpisodeAudioMeta(direct))!,
          direct,
          120_000,
          123_000,
        );
        expect(clip!.fragments).toEqual(expected!.fragments);
        expect((await index.get("ep", fetchRange)).meta!.totalSize).toBe(
          REAL_FILE_SIZE + 220,
        );
      },
    );

    it(
      "states the current total even when " + "the last size it saw is stale",
      async () => {
        const drive = fakeDrive(episodeFile());
        const fetchRange = rangeFetcherOver(proxyOver(drive));
        expect((await fetchRange(0, 99)).totalSize).toBe(REAL_FILE_SIZE);
        drive.replace(episodeFile(220));
        expect((await fetchRange(67_570, 100_832)).totalSize).toBe(
          REAL_FILE_SIZE + 220,
        );
      },
    );

    it(
      "an unchanged file costs no extra round trip: " +
        "the media request runs alongside the size check",
      async () => {
        const drive = fakeDrive(episodeFile());
        const fetchRange = rangeFetcherOver(proxyOver(drive));
        await fetchRange(0, 99); // first sight: nothing to speculate on
        drive.log.length = 0;
        await fetchRange(1000, 1999);
        // Both issued before either was awaited, and the media fetched once.
        expect(drive.log).toEqual(["size", "media bytes=1000-1999"]);
      },
    );

    it(
      "an open-ended range after a growth is re-asked against the new size, " +
        "not cut at the old end",
      async () => {
        const drive = fakeDrive(episodeFile());
        const proxy = proxyOver(drive);
        const ask = (range: string) =>
          proxy.serve(
            new Request("https://app.test/drive-audio/f1", {
              headers: { range },
            }),
            "f1",
            "client",
          );
        await ask("bytes=0-9");
        drive.replace(episodeFile(220));
        drive.log.length = 0;
        const res = await ask("bytes=100-");
        expect(res.status).toBe(206);
        expect(res.headers.get("content-range")).toBe(
          `bytes 100-${REAL_FILE_SIZE + 219}/${REAL_FILE_SIZE + 220}`,
        );
        expect((await res.arrayBuffer()).byteLength).toBe(
          REAL_FILE_SIZE + 220 - 100,
        );
        expect(drive.log).toEqual([
          "size",
          `media bytes=100-${REAL_FILE_SIZE - 1}`,
          `media bytes=100-${REAL_FILE_SIZE + 219}`,
        ]);
      },
    );

    it(
      "a failed size lookup falls back to the last size seen, " +
        "not to a whole-file 200",
      async () => {
        const drive = fakeDrive(episodeFile());
        const fetchRange = rangeFetcherOver(proxyOver(drive));
        await fetchRange(0, 99);
        drive.failSizeLookups();
        const { bytes, totalSize } = await fetchRange(200, 299);
        expect(totalSize).toBe(REAL_FILE_SIZE);
        expect(bytes.byteLength).toBe(100);
      },
    );

    it.each([401, 403, 404])(
      "does not reveal an old size after Drive returns %i",
      async (status) => {
        const drive = fakeDrive(episodeFile());
        let allowed = true;
        const proxy = createDriveAudioProxy({
          hasToken: async () => true,
          driveFetch: (...args) =>
            allowed
              ? drive.driveFetch(...args)
              : Promise.resolve(new Response(null, { status })),
        });
        await rangeFetcherOver(proxy)(0, 9);
        const request = new Request("https://app.test/drive-audio/f1", {
          headers: { range: `bytes=${REAL_FILE_SIZE}-` },
        });
        const first = await proxy.serve(request, "f1", "client");
        expect(first.status).toBe(416);
        expect(first.headers.get("content-range")).toBe(
          `bytes */${REAL_FILE_SIZE}`,
        );
        allowed = false;
        const denied = await proxy.serve(request, "f1", "client");
        expect(denied.status).toBe(status);
        expect(denied.headers.get("content-range")).toBeNull();
        expect(denied.headers.get("cache-control")).toContain("no-store");
      },
    );

    it("plays valid ranges if only the metadata request fails", async () => {
      const drive = fakeDrive(episodeFile());
      let denied = false;
      const proxy = createDriveAudioProxy({
        hasToken: async () => true,
        driveFetch: (...args) =>
          denied && args[0].endsWith("?fields=size")
            ? Promise.resolve(new Response(null, { status: 403 }))
            : drive.driveFetch(...args),
      });
      const read = rangeFetcherOver(proxy);
      await read(0, 9);
      denied = true;
      expect((await read(10, 19)).totalSize).toBe(REAL_FILE_SIZE);
    });

    it("checks access before sharing an in-flight 416", async () => {
      let finish!: (response: Response) => void;
      const pending = new Promise<Response>((resolve) => {
        finish = resolve;
      });
      let reads = 0;
      const proxy = createDriveAudioProxy({
        hasToken: async () => true,
        driveFetch: async () =>
          ++reads === 1 ? pending : new Response(null, { status: 403 }),
      });
      const outside = (id: number) =>
        proxy.serve(
          new Request(`https://app.test/drive-audio/f1?playback=${id}`, {
            headers: { range: "bytes=100-" },
          }),
          "f1",
          "client",
        );
      const first = outside(1);
      const later = outside(2);
      await Promise.resolve();
      expect(reads).toBe(1);
      finish(Response.json({ size: "100" }));
      expect((await first).status).toBe(416);
      const other = await later;
      expect(other.status).toBe(403);
      expect(other.headers.has("content-range")).toBe(false);
    });

    it("concurrent requests share one size lookup", async () => {
      const drive = fakeDrive(episodeFile());
      const fetchRange = rangeFetcherOver(proxyOver(drive));
      await Promise.all([
        fetchRange(0, 9),
        fetchRange(10, 19),
        fetchRange(20, 29),
      ]);
      expect(drive.log.filter((l) => l === "size")).toHaveLength(1);
    });

    it(
      "answers 401 without touching Drive " + "when no page can supply a token",
      async () => {
        const drive = fakeDrive(episodeFile());
        const res = await proxyOver(drive, false).serve(
          new Request("https://app.test/drive-audio/f1"),
          "f1",
          "client",
        );
        expect(res.status).toBe(401);
        expect(drive.log).toEqual([]);
      },
    );
  },
);
