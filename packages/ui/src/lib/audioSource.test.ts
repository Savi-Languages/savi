import { describe, expect, it, vi } from "vitest";

const getMedia = vi.fn();
const fetchRaw = vi.fn();
vi.mock("./instances", () => ({
  daemonApi: {
    audioUrl: (id: string) => `http://127.0.0.1:4030/audio/${id}`,
    fetchRaw: (...a: unknown[]) => fetchRaw(...a),
  },
  drive: {
    getMedia: (...a: unknown[]) => getMedia(...a),
    accessToken: async () => "tok",
    clearToken: () => {},
  },
}));
vi.mock("./driveAudioPath", () => ({
  driveAudioUrl: (id: string) => `/drive-audio/${id}`,
  driveHlsUrl: (id: string, ms: number | null) => `/drive-hls/${id}.m3u8?durationMs=${ms}`,
}));

import { episodeRangeFetcher, resolveAudioUrl } from "./audioSource";
import type { LibraryEpisode } from "./driveLibrary";

const driveEpisode = {
  id: "Show/Ep",
  source: "drive",
  drive: { audioFileId: "f1" },
} as unknown as LibraryEpisode;

const daemonEpisode = {
  id: "Show/Ep",
  source: "daemon",
} as unknown as LibraryEpisode;

function response(body: Uint8Array, status: number, contentRange?: string): Response {
  return {
    ok: status < 400,
    status,
    headers: { get: (h: string) => (h === "Content-Range" ? (contentRange ?? null) : null) },
    arrayBuffer: async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength),
  } as unknown as Response;
}

describe("episodeRangeFetcher", () => {
  it("reads daemon audio through the client, NEVER the global fetch", async () => {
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
      expect((init.headers as Record<string, string>).Range).toBe("bytes=0-1");
      expect(globalFetch).not.toHaveBeenCalled();
    } finally {
      globalThis.fetch = prev;
    }
  });

  it("returns the window and the true total from a 206", async () => {
    const window = new Uint8Array([9, 9, 9, 9]);
    getMedia.mockResolvedValueOnce(response(window, 206, "bytes 100-103/5000"));
    const r = await episodeRangeFetcher(driveEpisode)(100, 103);
    expect(Array.from(r.bytes)).toEqual([9, 9, 9, 9]);
    expect(r.totalSize).toBe(5000);
  });

  it("slices locally when the server IGNORES Range and sends the whole file", async () => {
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
  });

  it("rejects a 206 whose payload is not the window asked for", async () => {
    // Every offset computed from an oversized 206 is wrong by an unknown
    // amount — an error the caller can hear beats plausible wrong audio.
    const tooMuch = new Uint8Array(900);
    getMedia.mockResolvedValueOnce(response(tooMuch, 206, "bytes 0-899/5000"));
    await expect(episodeRangeFetcher(driveEpisode)(100, 103)).rejects.toThrow(/range mismatch/);
  });

  it("surfaces a failed fetch instead of returning empty bytes", async () => {
    getMedia.mockResolvedValueOnce(response(new Uint8Array(), 404));
    await expect(episodeRangeFetcher(driveEpisode)(0, 10)).rejects.toThrow(/404/);
  });

  it("routes Drive ranges through the /drive-audio proxy when a service worker controls the page", async () => {
    // In a page, a direct googleapis fetch is CORS-filtered: Google's
    // Access-Control-Expose-Headers omits Content-Range, so every clip's
    // very first range request threw "range response without Content-Range"
    // and review cards fell back to TTS — on the deployed web only, because
    // Tauri's Rust-issued fetch is exempt. The same-origin proxy is exempt
    // too, and it GUARANTEES a Content-Range on every 206.
    getMedia.mockClear();
    const postMessage = vi.fn();
    const addEventListener = vi.fn();
    vi.stubGlobal("navigator", { serviceWorker: { controller: { postMessage }, addEventListener } });
    const pageFetch = vi.fn(async () => response(new Uint8Array([7, 8]), 206, "bytes 0-1/900"));
    vi.stubGlobal("fetch", pageFetch);
    try {
      const r = await episodeRangeFetcher(driveEpisode)(0, 1);
      expect(r.totalSize).toBe(900);
      expect(Array.from(r.bytes)).toEqual([7, 8]);
      expect(getMedia).not.toHaveBeenCalled();
      const [url, init] = pageFetch.mock.calls[0] as unknown as [string, RequestInit];
      expect(url).toBe("/drive-audio/f1");
      expect((init.headers as Record<string, string>).Range).toBe("bytes=0-1");
      // The proxy authenticates with the token the page hands it — which must
      // arrive BEFORE the request it is meant to authenticate.
      expect(postMessage).toHaveBeenCalledWith({ type: "DRIVE_TOKEN", token: "tok" });
      expect(postMessage.mock.invocationCallOrder[0]).toBeLessThan(pageFetch.mock.invocationCallOrder[0]);
      // …and the page stands ready to answer a RESTARTED worker that lost it.
      expect(addEventListener).toHaveBeenCalledWith("message", expect.any(Function));
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("keeps the direct Drive request when no service worker is present", async () => {
    // The Tauri webview has no service worker and needs none — its injected
    // fetch issues from Rust, exempt from CORS response filtering.
    getMedia.mockClear();
    getMedia.mockResolvedValueOnce(response(new Uint8Array([1]), 206, "bytes 5-5/50"));
    const r = await episodeRangeFetcher(driveEpisode)(5, 5);
    expect(r.totalSize).toBe(50);
    expect(getMedia).toHaveBeenCalledWith("f1", "bytes=5-5");
  });
});

describe("resolveAudioUrl — HLS for Apple WebKit, the plain proxy for everyone else", () => {
  const withSw = (vendor: string, hls: string) => {
    vi.stubGlobal("navigator", {
      vendor,
      serviceWorker: { controller: { postMessage: vi.fn() }, addEventListener: vi.fn() },
    });
    vi.stubGlobal("document", { createElement: () => ({ canPlayType: (t: string) => (t === "application/vnd.apple.mpegurl" ? hls : "") }) });
  };
  const ep = { ...driveEpisode, durationMs: 1_800_023 } as unknown as LibraryEpisode;

  it("Safari / iOS: the playlist, with the plain proxy as the fallback", async () => {
    withSw("Apple Computer, Inc.", "maybe");
    try {
      expect(await resolveAudioUrl(ep)).toEqual({
        url: "/drive-hls/f1.m3u8?durationMs=1800023",
        fallbackUrl: "/drive-audio/f1",
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("Chrome (incl. Android, whose HLS support is not WebKit's) keeps the plain proxy", async () => {
    withSw("Google Inc.", "maybe");
    try {
      expect(await resolveAudioUrl(ep)).toEqual({ url: "/drive-audio/f1" });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("an Apple engine that can't play HLS keeps the plain proxy", async () => {
    withSw("Apple Computer, Inc.", "");
    try {
      expect(await resolveAudioUrl(ep)).toEqual({ url: "/drive-audio/f1" });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("daemon episodes are untouched", async () => {
    withSw("Apple Computer, Inc.", "maybe");
    try {
      expect(await resolveAudioUrl(daemonEpisode)).toEqual({ url: "http://127.0.0.1:4030/audio/Show/Ep" });
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
