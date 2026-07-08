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
