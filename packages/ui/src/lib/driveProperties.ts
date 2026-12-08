// Drive limits a custom property key and value to 124 UTF-8 bytes.
const PROP_BYTE_CAP = 124;
const utf8 = new TextEncoder();

function byteLen(s: string): number {
  return utf8.encode(s).length;
}

/** Longest prefix of `s` that fits `maxBytes` of UTF-8, cut on a code-point
 *  boundary (never mid-character). */
function utf8Prefix(s: string, maxBytes: number): string {
  let bytes = 0;
  let out = "";
  for (const ch of s) {
    const b = byteLen(ch);
    if (bytes + b > maxBytes) break;
    out += ch;
    bytes += b;
  }
  return out;
}

/** Fit a DISPLAY value (title, show name) into the property budget. */
export function fitProp(key: string, value: string): string {
  const budget = PROP_BYTE_CAP - byteLen(key);
  return byteLen(value) <= budget ? value : utf8Prefix(value, budget);
}

/** FNV-1a over UTF-16 units — 8 hex chars, deterministic across devices. */
function fnv1a(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

/** Fit an IDENTITY value (captureId, episodeId, showId). Unlike display text,
 *  a plain prefix is dangerous here: these values are JOIN KEYS (the remote
 *  index matches stamped `saviCaptureId` against the local manifest), and two
 *  long ids sharing a prefix would collide. A hash of the FULL id rides in the
 *  last 9 bytes, so distinct ids stay distinct. Values that already fit pass
 *  through untouched — every pre-existing Latin-named upload keeps its stamp.
 */
export function fitId(key: string, value: string): string {
  const budget = PROP_BYTE_CAP - byteLen(key);
  if (byteLen(value) <= budget) return value;
  return `${utf8Prefix(value, budget - 9)}~${fnv1a(value)}`;
}
