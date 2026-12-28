import type { Route } from "@playwright/test";

// Exercise the real audio element without contacting a provider.
export function silentAudio() {
  const dataSize = 8_000 * 2 * 30;
  const wav = Buffer.alloc(44 + dataSize);
  wav.write("RIFF", 0);
  wav.writeUInt32LE(36 + dataSize, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(8_000, 24);
  wav.writeUInt32LE(16_000, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(dataSize, 40);
  return wav;
}

export function servePlayerAudio(route: Route) {
  return route.fulfill(
    wavResponse(route.request().headers().range, silentAudio()),
  );
}

export function wavResponse(requestRange: string | undefined, wav: Buffer) {
  const range = /^bytes=(\d+)-(\d*)$/.exec(requestRange ?? "");
  const start = range ? Number(range[1]) : 0;
  const end = range?.[2]
    ? Math.min(Number(range[2]), wav.length - 1)
    : wav.length - 1;
  if (start > end) {
    return {
      status: 416,
      headers: { "Content-Range": `bytes */${wav.length}` },
      body: Buffer.alloc(0),
    };
  }
  return {
    status: range ? 206 : 200,
    headers: {
      "Content-Type": "audio/wav",
      "Accept-Ranges": "bytes",
      ...(range
        ? { "Content-Range": `bytes ${start}-${end}/${wav.length}` }
        : {}),
    },
    body: wav.subarray(start, end + 1),
  };
}

export function usesPlayerAudio(url: URL) {
  if (url.hostname !== "127.0.0.1") return false;
  // Vite fingerprints the bundled sample, but serves its name as-is in dev.
  const sample =
    url.pathname.endsWith("/qa-audio.m4a") ||
    /^\/assets\/qa-audio-[\w-]+\.m4a$/.test(url.pathname);
  return (
    (sample && url.searchParams.has("episode")) ||
    (url.pathname.startsWith("/v2/episodes/") &&
      url.pathname.endsWith("/audio"))
  );
}
