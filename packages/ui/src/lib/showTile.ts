// Generated show artwork (SV-22).
//
// Built FIRST, before any real poster lookup, because it is also the loading
// state and the error state — so the shows grid looks finished whether or not
// artwork ever resolves. A deterministic hue means a show keeps the same tile
// forever, which is what makes the grid scannable by colour.

/** Stable 32-bit hash. FNV-1a: tiny, and it avoids the clustering a naive
 *  charCode sum produces for the near-identical keys we get from one platform
 *  ("netflix:80209013" vs "netflix:80209014"). */
/** Scripts with no inter-word spaces: initials are taken per character. */
const CJK_SCRIPTS =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]|\p{Script=Hangul}/u;

function hash32(input: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

export interface GeneratedTile {
  /** A CSS gradient for the tile background. */
  background: string;
  /** One or two letters drawn over it. */
  initials: string;
  scene: number;
}

/**
 * Deterministic artwork for a show.
 *
 * Hues avoid a band around the accent (see HUE_EXCLUDE_*), so a tile is never
 * mistaken for an interactive element; saturation and lightness stay in a
 * narrow dark range so the grid reads as one surface rather than a paintbox.
 */
export function generatedTile(showKey: string, label: string): GeneratedTile {
  const h = hash32(showKey || label);
  const hue = safeHue(h % HUE_ARC);
  // Offset the second stop within the SAME safe mapping — adding 28 degrees
  // raw would walk a hue right back into the excluded band.
  const hue2 = safeHue(((h % HUE_ARC) + 28) % HUE_ARC);
  const sat = 30 + ((h >>> 9) % 16); // 30-45%
  const light = 20 + ((h >>> 17) % 8); // 20-27%
  return {
    background:
      `linear-gradient(145deg, hsl(${hue} ${sat}% ${light}%), ` +
      `hsl(${hue2} ${sat}% ${Math.max(12, light - 8)}%))`,
    initials: initialsOf(label),
    scene: (h ^ (h >>> 16)) & 3,
  };
}

/** The accent (#4cc2ff) sits near 199 degrees. Excluding a band around it
 *  keeps a tile from ever reading as an interactive element. */
const HUE_EXCLUDE_FROM = 175;
const HUE_EXCLUDE_TO = 215;
const HUE_ARC = 360 - (HUE_EXCLUDE_TO - HUE_EXCLUDE_FROM);

/** Map [0, HUE_ARC) onto the circle minus the excluded band. */
function safeHue(n: number): number {
  return n < HUE_EXCLUDE_FROM ? n : n + (HUE_EXCLUDE_TO - HUE_EXCLUDE_FROM);
}

/** Up to two initials from a show name. Never empty — a tile always draws
 *  something. */
export function initialsOf(label: string): string {
  const trimmed = label.trim();
  if (trimmed.length === 0) return "?";

  // CJK first, and regardless of word count: two glyphs carry real meaning,
  // whereas a Latin-style initialism of Korean words ("사랑의 불시착" -> "사불")
  // is not a convention anyone reads.
  const cjk = trimmed.match(
    /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u,
  );
  if (cjk) {
    const glyphs = [...trimmed].filter((c) => CJK_SCRIPTS.test(c));
    return glyphs.slice(0, 2).join("");
  }

  // Split on separators AND punctuation, so "S.W.A.T." yields SW rather than
  // keeping the dot.
  const words = trimmed
    .replace(/(\p{L})['’](?=\p{L})/gu, "$1")
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length > 0);
  if (words.length === 0) return trimmed.slice(0, 1).toUpperCase();
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return (words[0][0] + words[1][0]).toUpperCase();
}

/**
 * A free, keyless thumbnail for a YouTube-sourced show.
 *
 * TMDB can't resolve YouTube, but every video has a predictable thumbnail URL.
 * The video id survives in `captureId` as `youtube_<11 chars>` —
 * `capture::safe` maps `:` to `_` and keeps `[A-Za-z0-9._-]`, and YouTube ids
 * are exactly 11 characters of `[A-Za-z0-9_-]`, so the pattern is unambiguous.
 *
 * Returns `null` for anything else, which falls through to a generated tile.
 * Note the result is 16:9 and the tiles are 2:3 — the caller must letterbox.
 */
export function youtubeThumbnail(
  captureId: string | null | undefined,
): string | null {
  if (!captureId) return null;
  const m = /^youtube_([A-Za-z0-9_-]{11})$/.exec(captureId);
  return m ? `https://i.ytimg.com/vi/${m[1]}/hqdefault.jpg` : null;
}
