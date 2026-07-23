// Display names for library episodes. Stored titles come from streaming-site
// subtitle-track names and can carry cruft ("S01E15 Episode 15 - es - Spanish
// (Latin America) [CC].nfimsc"); the show lives in the library id's folder
// component ("Go Live Your Way/S01E15 …"). These helpers are pure display
// derivations — stored metadata is never rewritten.

/** The capture-side placeholder folder for shows we couldn't identify. */
const UNKNOWN_SHOW = "unknown show";

/** The episode's show (the id's folder component), or null for flat/legacy
 *  ids and the "Unknown Show" placeholder. */
export function showOf(ep: { id: string }): string | null {
  const slash = ep.id.indexOf("/");
  if (slash <= 0) return null;
  const show = ep.id.slice(0, slash).trim();
  if (show.length === 0 || show.toLowerCase() === UNKNOWN_SHOW) return null;
  return show;
}

// Trailing subtitle-container extension (incl. Netflix's .nfimsc IMSC files).
const EXTENSION_TAIL = /\.(?:srt|vtt|ass|ssa|sub|ttml|dfxp|nfimsc)$/i;
// Netflix-style track-label tail: " - es - Spanish (Latin America) [CC]".
// Anchored on the " - xx - " language-code segment so a real title's dashes
// are never eaten.
const TRACK_LABEL_TAIL = /\s+-\s+[A-Za-z]{2,3}(?:-[A-Za-z]{2,4})?\s+-\s+[^-]*$/;
// A bare parenthesized language label, optionally followed by [CC].
const LANGUAGE_TAIL = /\s*\([A-Za-z][A-Za-z ]*\)\s*(?:\[CC\])?$/;
// The canonical season/episode marker.
const SEASON_EPISODE = /\bS(\d{1,3})E(\d{1,4})\b/i;

/** The title minus subtitle-file cruft; the raw title when stripping would
 *  leave nothing. */
export function cleanTitle(title: string): string {
  const cleaned = title
    .replace(EXTENSION_TAIL, "")
    .replace(TRACK_LABEL_TAIL, "")
    .replace(LANGUAGE_TAIL, "")
    .trim();
  return cleaned.length > 0 ? cleaned : title.trim();
}

/** The human display name: "<Show> S01E15" when both the show and a
 *  season/episode marker are known; otherwise the best available parts. */
export function displayTitle(ep: { id: string; title: string }): string {
  const show = showOf(ep);
  const cleaned = cleanTitle(ep.title);
  const marker = cleaned.match(SEASON_EPISODE);

  if (show !== null && marker !== null) {
    return `${show} S${marker[1]}E${marker[2]}`;
  }
  if (show !== null && !cleaned.toLowerCase().startsWith(show.toLowerCase())) {
    return `${show} — ${cleaned}`;
  }
  return cleaned;
}
