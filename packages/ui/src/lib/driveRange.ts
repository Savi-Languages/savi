// Range planning + response headers for the service worker's /drive-audio
// proxy.
//
// WHY THIS EXISTS (the bug it fixes): the proxy used to clone Drive's response
// headers onto its own Response. That silently dropped `Content-Range`, because
// the upstream fetch is CROSS-ORIGIN and `Content-Range` is not a
// CORS-safelisted response header — Drive does not name it in
// `Access-Control-Expose-Headers`, so `res.headers` simply does not contain it.
// The result was a 206 with no Content-Range: legal-looking (correct status,
// correct `audio/mp4`, correct byte count) but malformed per RFC 9110 §14.4,
// and <audio> rejects it with "no supported source was found". The whole-file
// `drive-blob` path never hit this, which is why it only ever broke on the
// deployed web build (the only one that registers a service worker).
//
// So: never forward upstream headers. Compute the range ourselves against a
// known total and state it explicitly.

import { parseRangeHeader } from "./rangeResponse";

/** Drive's `alt=media` serves audio as application/octet-stream, which WebKit's
 *  <audio> rejects outright. Every path that hands Drive bytes to a media
 *  element forces this same MIME (see audioSource.ts's drive-blob branch). */
export const DRIVE_AUDIO_MIME = "audio/mp4";

export type DriveRangePlan =
  /**
   * Serve the whole file: no Range header, an ignorable one, or unknown size.
   */
  | { kind: "full" }
  | { kind: "range"; start: number; end: number }
  | { kind: "unsatisfiable"; total: number };

/**
 * Decide what to ask Drive for. `total` is null when the size lookup failed —
 * we then serve the whole file rather than emit a 206 we cannot describe, since
 * a Range-less 200 is something every media element handles.
 */
export function planDriveRange(
  rangeHeader: string | null,
  total: number | null,
): DriveRangePlan {
  if (total === null) return { kind: "full" };
  const parsed = parseRangeHeader(rangeHeader, total);
  if (parsed === "unsatisfiable") return { kind: "unsatisfiable", total };
  if (parsed === null) return { kind: "full" };
  return { kind: "range", start: parsed.start, end: parsed.end };
}

/** The upstream `Range` header for a plan, or null to fetch the whole file. */
export function upstreamRangeHeader(plan: DriveRangePlan): string | null {
  return plan.kind === "range" ? `bytes=${plan.start}-${plan.end}` : null;
}

/**
 * Response headers for the proxied body — built fresh, never cloned from
 * upstream (see the file header). A "range" plan ALWAYS carries Content-Range;
 * that invariant is the whole point of this module.
 */
export function driveAudioHeaders(
  plan: DriveRangePlan,
  total: number | null,
): Record<string, string> {
  // A new player in this tab may belong to a different Drive account.
  const headers: Record<string, string> = {
    "content-type": DRIVE_AUDIO_MIME,
    "cache-control": "private, no-store",
  };
  // Only advertise range support when we know the size well enough to honour
  // it.
  if (total !== null) headers["accept-ranges"] = "bytes";

  if (plan.kind === "range") {
    headers["content-range"] = `bytes ${plan.start}-${plan.end}/${total}`;
    headers["content-length"] = String(plan.end - plan.start + 1);
  } else if (plan.kind === "full" && total !== null) {
    headers["content-length"] = String(total);
  }
  return headers;
}
