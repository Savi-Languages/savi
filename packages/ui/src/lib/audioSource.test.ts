import { describe, expect, it, vi } from "vitest";

const getMedia = vi.fn();
const saved = vi.fn();
const getSidecar = vi.fn();
const fetchRaw = vi.fn();
vi.mock("./instances", () => ({
  episodeCache: { saved: (...a: unknown[]) => saved(...a) },
  daemonApi: {
    getSidecar: (...args: unknown[]) => getSidecar(...args),
    audioUrl: (id: string) => `http://127.0.0.1:4030/audio/${id}`,
    fetchRaw: (...a: unknown[]) => fetchRaw(...a),
  },
  drive: {
    getMedia: (...a: unknown[]) => getMedia(...a),
    accessToken: async () => "tok",
    renewAccessToken: async () => "new",
  },
}));
import {
  episodeRangeFetcher,
  resolveAudioUrl,
  resolveSidecar,
} from "./audioSource";
import { driveAudioFileId } from "./driveAudioPath";
import { DRIVE_AUDIO_SCOPE } from "./swDriveToken";
import { daemonApi } from "./instances";
import type { LibraryEpisode } from "./driveLibrary";

function acknowledgeScope(_: unknown, [port]: [MessagePort]) {
  port.postMessage(DRIVE_AUDIO_SCOPE);
  port.close();
}

const driveEpisode = {
  id: "Show/Ep",
  source: "drive",
  drive: { audioFileId: "f1" },
} as unknown as LibraryEpisode;

const daemonEpisode = {
  id: "Show/Ep",
  source: "daemon",
} as unknown as LibraryEpisode;

function response(
  body: Uint8Array,
  status: number,
  contentRange?: string,
): Response {
  return {
    ok: status < 400,
    status,
    headers: {
      get: (h: string) =>
        h === "Content-Range" ? (contentRange ?? null) : null,
    },
    arrayBuffer: async () =>
      body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength),
  } as unknown as Response;
}

describe("episodeRangeFetcher", () => {
  it(
    "reads daemon audio through the client, " + "NEVER the global fetch",
    async () => {
      // The bug this pins cost four rounds of investigation.
      //
      // The daemon serves no `Access-Control-*` headers, so a webview-origin
      // `fetch` to it is rejected before a byte is readable:
      //
      //   Origin http://localhost:1420 is not allowed by
      //   Access-Control-Allow-Origin. Status code: 206
      //
      // The desktop injects a Tauri HTTP fetch into the client, which issues
      // from Rust and is exempt. Reaching for the global `fetch` here therefore
      // broke LOCAL episodes only, while Drive ones kept working — and the
      // failure surfaced as "not fragmented", a claim about the audio format.
      // Nothing about the symptom pointed at the transport.
      const globalFetch = vi.fn(async () => {
        throw new TypeError("Load failed"); // what a CORS rejection looks like
      });
      const prev = globalThis.fetch;
      globalThis.fetch = globalFetch as unknown as typeof fetch;
      try {
        fetchRaw.mockResolvedValueOnce(
          response(new Uint8Array([1, 2]), 206, "bytes 0-1/900"),
        );
        const r = await episodeRangeFetcher(daemonEpisode)(0, 1);
        expect(r.totalSize).toBe(900);
        expect(Array.from(r.bytes)).toEqual([1, 2]);
        expect(fetchRaw).toHaveBeenCalledTimes(1);
        const [url, init] = fetchRaw.mock.calls[0] as [string, RequestInit];
        expect(url).toContain("/audio/");
        expect((init.headers as Record<string, string>).Range).toBe(
          "bytes=0-1",
        );
        expect(globalFetch).not.toHaveBeenCalled();
      } finally {
        globalThis.fetch = prev;
      }
    },
  );

  it("returns the window and the true total from a 206", async () => {
    const window = new Uint8Array([9, 9, 9, 9]);
    getMedia.mockResolvedValueOnce(response(window, 206, "bytes 100-103/5000"));
    const r = await episodeRangeFetcher(driveEpisode)(100, 103);
    expect(Array.from(r.bytes)).toEqual([9, 9, 9, 9]);
    expect(r.totalSize).toBe(5000);
  });

  it(
    "slices locally when the server IGNORES " +
      "Range and sends the whole file",
    async () => {
      // The founder's worst symptom: clips that played the episode's intro
      // music instead of the line. A 200 with the whole file, appended in
      // `sequence` mode (which lays media at zero regardless of its internal
      // timestamps), starts playback at the beginning of the episode —
      // confidently, with no error anywhere.
      const whole = new Uint8Array(5000).map((_, i) => i % 251);
      getMedia.mockResolvedValueOnce(response(whole, 200));
      const r = await episodeRangeFetcher(driveEpisode)(100, 103);
      // The requested window, not the file.
      expect(r.bytes.byteLength).toBe(4);
      expect(Array.from(r.bytes)).toEqual([100, 101, 102, 103]);
      // The total is still right, so index offsets stay correct.
      expect(r.totalSize).toBe(5000);
    },
  );

  it("rejects a 206 whose payload is not the window asked for", async () => {
    // Every offset computed from an oversized 206 is wrong by an unknown
    // amount — an error the caller can hear beats plausible wrong audio.
    const tooMuch = new Uint8Array(900);
    getMedia.mockResolvedValueOnce(response(tooMuch, 206, "bytes 0-899/5000"));
    await expect(episodeRangeFetcher(driveEpisode)(100, 103)).rejects.toThrow(
      /range mismatch/,
    );
  });

  it("surfaces a failed fetch instead of returning empty bytes", async () => {
    getMedia.mockResolvedValueOnce(response(new Uint8Array(), 404));
    await expect(episodeRangeFetcher(driveEpisode)(0, 10)).rejects.toThrow(
      /404/,
    );
  });

  it(
    "routes Drive ranges through the /drive-audio proxy when a service " +
      "worker controls the page",
    async () => {
      // In a page, a direct googleapis fetch is CORS-filtered: Google's
      // Access-Control-Expose-Headers omits Content-Range, so every clip's
      // very first range request threw "range response without Content-Range"
      // and review cards fell back to TTS — on the deployed web only, because
      // Tauri's Rust-issued fetch is exempt. The same-origin proxy is exempt
      // too, and it GUARANTEES a Content-Range on every 206.
      getMedia.mockClear();
      const postMessage = vi.fn(acknowledgeScope);
      const addEventListener = vi.fn();
      vi.stubGlobal("navigator", {
        serviceWorker: { controller: { postMessage }, addEventListener },
      });
      const pageFetch = vi.fn(async () =>
        response(new Uint8Array([7, 8]), 206, "bytes 0-1/900"),
      );
      vi.stubGlobal("fetch", pageFetch);
      try {
        const r = await episodeRangeFetcher(driveEpisode)(0, 1);
        expect(r.totalSize).toBe(900);
        expect(Array.from(r.bytes)).toEqual([7, 8]);
        expect(getMedia).not.toHaveBeenCalled();
        const [url, init] = pageFetch.mock.calls[0] as unknown as [
          string,
          RequestInit,
        ];
        expect(url).toBe("/drive-audio/f1");
        expect(init.cache).toBe("no-store");
        expect((init.headers as Record<string, string>).Range).toBe(
          "bytes=0-1",
        );
        expect(postMessage).toHaveBeenCalledExactlyOnceWith(
          { type: DRIVE_AUDIO_SCOPE },
          [expect.anything()],
        );
        expect(postMessage.mock.invocationCallOrder[0]).toBeLessThan(
          pageFetch.mock.invocationCallOrder[0],
        );
        expect(addEventListener).toHaveBeenCalledWith(
          "message",
          expect.any(Function),
        );
      } finally {
        vi.unstubAllGlobals();
      }
    },
  );

  it(
    "keeps a pre-upgrade worker out " + "of new playback and range requests",
    async () => {
      const postMessage = vi.fn((_: unknown, [port]: [MessagePort]) =>
        port.close(),
      );
      vi.stubGlobal("navigator", {
        serviceWorker: {
          controller: { postMessage },
          addEventListener: vi.fn(),
        },
      });
      getMedia.mockClear();
      getMedia.mockResolvedValueOnce(
        response(new Uint8Array([1]), 206, "bytes 5-5/50"),
      );
      try {
        expect((await episodeRangeFetcher(driveEpisode)(5, 5)).totalSize).toBe(
          50,
        );
        expect(getMedia).toHaveBeenCalledWith("f1", "bytes=5-5", undefined);
        expect(postMessage).toHaveBeenCalledExactlyOnceWith(
          { type: DRIVE_AUDIO_SCOPE },
          [expect.anything()],
        );
      } finally {
        vi.unstubAllGlobals();
      }
    },
  );

  it("tries the same scoped worker again after a slow handshake", async () => {
    const postMessage = vi
      .fn(acknowledgeScope)
      .mockImplementationOnce((_, [port]) => port.close());
    vi.stubGlobal("navigator", {
      serviceWorker: { controller: { postMessage }, addEventListener: vi.fn() },
    });
    getMedia.mockClear();
    getMedia.mockResolvedValueOnce(
      response(new Uint8Array([1]), 206, "bytes 0-0/50"),
    );
    const pageFetch = vi.fn(async () =>
      response(new Uint8Array([2]), 206, "bytes 0-0/50"),
    );
    vi.stubGlobal("fetch", pageFetch);
    try {
      const read = episodeRangeFetcher(driveEpisode);
      expect(Array.from((await read(0, 0)).bytes)).toEqual([1]);
      expect(Array.from((await read(0, 0)).bytes)).toEqual([2]);
      expect(postMessage).toHaveBeenCalledTimes(2);
      expect(getMedia).toHaveBeenCalledOnce();
      expect(pageFetch).toHaveBeenCalledOnce();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("gives a new Drive player its own token-free media URL", async () => {
    vi.stubGlobal("navigator", {
      serviceWorker: {
        controller: { postMessage: vi.fn(acknowledgeScope) },
        addEventListener: vi.fn(),
      },
    });
    try {
      const first = await resolveAudioUrl(driveEpisode);
      const next = await resolveAudioUrl(driveEpisode);
      expect(next.url).not.toBe(first.url);
      for (const { url } of [first, next]) {
        const src = new URL(url, "https://app.test");
        expect(driveAudioFileId(src.pathname)).toBe("f1");
        expect(src.search).toMatch(/^\?playback=[\da-f-]+$/i);
      }
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it(
    "keeps the direct Drive request " + "when no service worker is present",
    async () => {
      // The Tauri webview has no service worker and needs none — its injected
      // fetch issues from Rust, exempt from CORS response filtering.
      getMedia.mockClear();
      getMedia.mockResolvedValueOnce(
        response(new Uint8Array([1]), 206, "bytes 5-5/50"),
      );
      const r = await episodeRangeFetcher(driveEpisode)(5, 5);
      expect(r.totalSize).toBe(50);
      expect(getMedia).toHaveBeenCalledWith("f1", "bytes=5-5", undefined);
    },
  );
});

it("preserves object URLs for a local recording", async () => {
  const url = URL.createObjectURL(new Blob(["synthetic"]));
  const source = vi.spyOn(daemonApi, "audioUrl").mockReturnValue(url);
  try {
    const ep = { ...daemonEpisode, captureId: "qa-2" };
    const local = await resolveAudioUrl(ep);
    const original = await resolveAudioUrl({ ...ep, playback: "original" });
    expect(local.url).toBe(url);
    expect(original.url).toBe(url);
    expect(await (await fetch(local.url)).text()).toBe("synthetic");
  } finally {
    source.mockRestore();
    URL.revokeObjectURL(url);
  }
});

it("identifies the same capture for media, ranges and transcript", async () => {
  const ep = { ...daemonEpisode, captureId: "A/日本&B" };
  const { url } = await resolveAudioUrl(ep);
  expect(new URL(url).searchParams.get("capture")).toBe(ep.captureId);
  fetchRaw.mockResolvedValueOnce(
    response(new Uint8Array([1, 2]), 206, "bytes 0-1/5"),
  );
  await episodeRangeFetcher(ep)(0, 1);
  expect(fetchRaw.mock.lastCall?.[0]).toBe(url);
  getSidecar.mockResolvedValueOnce({ lines: [] });
  await resolveSidecar(ep);
  expect(getSidecar).toHaveBeenCalledWith(ep.id, false, ep.captureId);
});

it("uses only the cached pair when On device is selected", async () => {
  const ep = { ...daemonEpisode, captureId: "A", playback: "saved" as const };
  saved
    .mockResolvedValueOnce(new Response("audio"))
    .mockResolvedValueOnce(Response.json({ lines: [] }));
  const audio = await resolveAudioUrl(ep);
  try {
    expect(audio.url).toMatch(/^blob:/);
    expect(await resolveSidecar(ep)).toEqual({ lines: [] });
    expect(saved.mock.calls).toEqual([
      [ep.id, "audio", "A"],
      [ep.id, "sidecar", "A"],
    ]);
  } finally {
    audio.revoke?.();
  }
  saved.mockRejectedValueOnce(Error("Unavailable"));
  await expect(resolveAudioUrl(ep)).rejects.toThrow("Unavailable");
  const original = await resolveAudioUrl({ ...ep, playback: "original" });
  expect(original.url).toContain("?original=1");
});
