// Range-aware response building for the service worker's episode-audio path.
//
// iOS <audio> in a standalone PWA sends Range requests (including a 2-byte
// `bytes=0-1` probe before committing to playback). When the SW serves a
// cached full audio body it MUST answer those with real 206 slices —
// returning a 200 full body to a ranged media request breaks playback on
// WebKit. This module is pure (ArrayBuffer in, status/headers/body out) so
// vitest can cover it exhaustively without a service-worker environment;
// src/sw.ts is just glue around it.
//
// Range grammar handled (single byte-range only, per RFC 9110):
//   bytes=A-B   closed range          → 206, end clamped to size-1
//   bytes=A-    open-ended            → 206 from A to end
//   bytes=-N    suffix (last N bytes) → 206; N >= size serves the whole body
// Policy:
//   - No/malformed/multi-range header → 200 full body (Range is advisory;
//     a server MAY ignore an invalid or unsupported header).
//   - Syntactically valid but unsatisfiable (A >= size, or `bytes=-0`)
//     → 416 with `Content-Range: bytes */<size>` and an empty body.

export interface BuiltRangeResponse {
  status: 200 | 206 | 416;
  statusText: string;
  headers: Record<string, string>;
  /** Null only for 416 (no body). */
  body: ArrayBuffer | null;
}

type ParsedRange = { start: number; end: number } | "unsatisfiable" | null;

/**
 * A single byte-range spec; the unit token is case-insensitive per RFC 9110.
 */
const RANGE_RE = /^bytes=(\d*)-(\d*)$/i;

/**
 * Parse a Range header against a body of `size` bytes.
 * Returns inclusive offsets, "unsatisfiable", or null when the header is
 * absent/malformed and should be ignored (→ 200 full).
 */
export function parseRangeHeader(
  rangeHeader: string | null,
  size: number,
): ParsedRange {
  if (rangeHeader === null) return null;
  const m = RANGE_RE.exec(rangeHeader.trim());
  if (!m) return null;
  const [, rawStart, rawEnd] = m;
  if (rawStart === "" && rawEnd === "") return null; // "bytes=-" is malformed

  if (rawStart === "") {
    // Suffix range: last N bytes. N of 0 is unsatisfiable by definition.
    const suffix = Number(rawEnd);
    if (suffix === 0 || size === 0) return "unsatisfiable";
    return { start: Math.max(0, size - suffix), end: size - 1 };
  }

  const start = Number(rawStart);
  if (start >= size) return "unsatisfiable"; // also covers size === 0
  if (rawEnd === "") return { start, end: size - 1 };

  const end = Number(rawEnd);
  if (end < start) return null; // invalid spec → ignore header
  return { start, end: Math.min(end, size - 1) };
}

/**
 * Build the status/headers/body triple for serving `fullBody` (a cached,
 * complete audio file) against an optional Range header.
 */
export function buildRangeResponse(
  fullBody: ArrayBuffer,
  rangeHeader: string | null,
  contentType: string | null,
): BuiltRangeResponse {
  const size = fullBody.byteLength;
  const type = contentType ?? "application/octet-stream";
  const parsed = parseRangeHeader(rangeHeader, size);

  if (parsed === "unsatisfiable") {
    return {
      status: 416,
      statusText: "Range Not Satisfiable",
      headers: {
        "accept-ranges": "bytes",
        "content-range": `bytes */${size}`,
        "content-length": "0",
      },
      body: null,
    };
  }

  if (parsed === null) {
    return {
      status: 200,
      statusText: "OK",
      headers: {
        "accept-ranges": "bytes",
        "content-type": type,
        "content-length": String(size),
      },
      body: fullBody,
    };
  }

  const { start, end } = parsed;
  return {
    status: 206,
    statusText: "Partial Content",
    headers: {
      "accept-ranges": "bytes",
      "content-type": type,
      "content-range": `bytes ${start}-${end}/${size}`,
      "content-length": String(end - start + 1),
    },
    body: fullBody.slice(start, end + 1),
  };
}
