import { Capacitor, registerPlugin } from "@capacitor/core";
import { Filesystem } from "@capacitor/filesystem";
import { Preferences } from "@capacitor/preferences";
import { api } from "@savi/ui";
import { accountSubject } from "../../../packages/ui/src/lib/accountSubject";
import type { LibraryEpisode } from "../../../packages/ui/src/lib/driveLibrary";
import type { RecapSegment } from "../../../packages/ui/src/lib/recapSource";
import { savedOrCached, mobileAudio } from "./mediaCache";
import { materializeAudio } from "./materializeAudio";
import { readingClip } from "@ui/lib/readingLocalTools";
function guard(owner: string) {
  if (accountSubject(api.token) !== owner)
    throw Error("Account changed while building the recap");
}
const media = registerPlugin<{
  buildReel(options: {
    url: string;
    segments: RecapSegment[];
  }): Promise<{ url: string; durationMs: number }>;
}>("SaviMedia");

export async function nativeStudyClip(
  url: string,
  startMs: number,
  endMs: number,
): Promise<string> {
  const owner = accountSubject(api.token);
  const input = await materializeAudio(url);
  let output: string | undefined;
  try {
    // Give the AAC encoder room at both edges, then trim on PCM samples.
    // Encoding just the requested window can lose the last partial frame.
    const from = Math.max(0, startMs - 250);
    const clip = await media.buildReel({
      url: input.url,
      segments: [{ startMs: from, endMs: endMs + 250 }],
    });
    output = clip.url;
    guard(owner);
    // Decode only this short excerpt in the WebView. A full episode's PCM
    // can exhaust the renderer's memory even when its AAC file is small.
    const file = await Filesystem.readFile({ path: output });
    const blob =
      typeof file.data === "string"
        ? new Blob([Uint8Array.from(atob(file.data), (c) => c.charCodeAt(0))], {
            type: "audio/mp4",
          })
        : file.data;
    const wav = await readingClip(blob, startMs - from, endMs - from);
    guard(owner);
    return wav;
  } finally {
    if (output) await Filesystem.deleteFile({ path: output }).catch(() => {});
    await input.dispose();
  }
}
async function keyFor(ep: LibraryEpisode, owner: string) {
  const hash = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(
      JSON.stringify([owner, ep.captureId ?? ep.id, ep.drive?.audioRevision]),
    ),
  );
  return (
    "recap:" +
    Array.from(new Uint8Array(hash), (n) =>
      n.toString(16).padStart(2, "0"),
    ).join("")
  );
}
export const nativeRecap = {
  async existing(ep: LibraryEpisode) {
    const owner = accountSubject(api.token),
      key = await keyFor(ep, owner);
    const { value } = await Preferences.get({ key });
    if (value)
      try {
        if ((await Filesystem.stat({ path: value })).size > 0) {
          guard(owner);
          return { url: Capacitor.convertFileSrc(value) };
        }
      } catch {
        /* The OS may reclaim a generated cache file. */
      }
    guard(owner);
    if (!ep.drive?.recapFileId) return null;
    return {
      url: Capacitor.convertFileSrc(
        await savedOrCached(
          ep.drive.recapFileId,
          ".m4a",
          ep.drive.recapRevision,
        ),
      ),
    };
  },
  async build(ep: LibraryEpisode, segments: RecapSegment[]) {
    const owner = accountSubject(api.token),
      key = await keyFor(ep, owner);
    const source = await mobileAudio(ep);
    guard(owner);
    const result = await media.buildReel({ url: source.url, segments });
    if (accountSubject(api.token) !== owner) {
      await Filesystem.deleteFile({ path: result.url });
      throw Error("Account changed while building the recap");
    }
    let previous: { value: string | null } = { value: null };
    try {
      previous = await Preferences.get({ key });
      guard(owner);
      await Preferences.set({ key, value: result.url });
      guard(owner);
    } catch (error) {
      await Filesystem.deleteFile({ path: result.url }).catch(() => {});
      throw error;
    }
    if (previous.value)
      await Filesystem.deleteFile({ path: previous.value }).catch(() => {});
    guard(owner);
    return { url: Capacitor.convertFileSrc(result.url) };
  },
};
