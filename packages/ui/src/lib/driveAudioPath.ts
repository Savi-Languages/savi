// The virtual path the service worker intercepts for Drive media, and its
// pure parser. A LEAF module (no imports) so the service-worker bundle can use
// it without dragging in the app singletons.

/** The path prefix `<audio src>` uses; the SW rewrites it to a Drive fetch. */
export const DRIVE_AUDIO_PREFIX = "/drive-audio/";

/** The Drive file id in a `/drive-audio/<id>` pathname, or null when the path
 *  isn't a drive-audio request (or carries a nested/empty id). */
export function driveAudioFileId(pathname: string): string | null {
  if (!pathname.startsWith(DRIVE_AUDIO_PREFIX)) return null;
  const id = decodeURIComponent(pathname.slice(DRIVE_AUDIO_PREFIX.length));
  return id.length > 0 && !id.includes("/") ? id : null;
}

/** Build the token-free `<audio>` src for a Drive audio file. */
export function driveAudioUrl(fileId: string): string {
  return `${DRIVE_AUDIO_PREFIX}${encodeURIComponent(fileId)}`;
}

/** The path prefix of the HLS playlist the SW builds for a Drive audio file —
 *  Apple WebKit's way to stream it (lib/hlsPlaylist.ts). */
export const DRIVE_HLS_PREFIX = "/drive-hls/";
const HLS_SUFFIX = ".m3u8";

/** The Drive file id in a `/drive-hls/<id>.m3u8` pathname, or null. */
export function driveHlsFileId(pathname: string): string | null {
  if (!pathname.startsWith(DRIVE_HLS_PREFIX) || !pathname.endsWith(HLS_SUFFIX)) return null;
  const id = decodeURIComponent(pathname.slice(DRIVE_HLS_PREFIX.length, -HLS_SUFFIX.length));
  return id.length > 0 && !id.includes("/") ? id : null;
}

/** The playlist URL for a Drive audio file. `durationMs` (the library's known
 *  length) lets a pre-0.76.5 file — no `sidx` to read it from — get an exact
 *  last segment. */
export function driveHlsUrl(fileId: string, durationMs: number | null): string {
  const base = `${DRIVE_HLS_PREFIX}${encodeURIComponent(fileId)}${HLS_SUFFIX}`;
  return durationMs !== null && durationMs > 0 ? `${base}?durationMs=${Math.round(durationMs)}` : base;
}
