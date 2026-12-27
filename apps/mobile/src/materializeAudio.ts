import { Filesystem, Directory } from "@capacitor/filesystem";
import { Capacitor } from "@capacitor/core";
/** Reader imports already reside as account-scoped blobs. Copy them to native
 * cache in bounded chunks so AVPlayer/MediaPlayer can decode without passing an
 * entire book through one base64 bridge message. Never uploads audio. */
export async function materializeAudio(
  src: string,
  current: () => boolean = () => true,
): Promise<{ url: string; dispose(): Promise<void> }> {
  if (!src.startsWith("blob:")) return { url: src, dispose: async () => {} };
  // Capacitor 8 proxies external GETs to native HTTP, which cannot resolve
  // browser-owned blob URLs. Use the original WebView fetch retained by the
  // bridge.
  const localFetch =
    (globalThis as typeof globalThis & { CapacitorWebFetch?: typeof fetch })
      .CapacitorWebFetch ?? fetch;
  const blob = await (await localFetch.call(globalThis, src)).blob();
  const extension = blob.type.includes("mpeg")
    ? "mp3"
    : blob.type.includes("wav")
      ? "wav"
      : blob.type.includes("ogg")
        ? "ogg"
        : blob.type.includes("webm")
          ? "webm"
          : "m4a";
  const path = `playback/${crypto.randomUUID()}.${extension}`;
  const dispose = async () => {
    await Filesystem.deleteFile({ path, directory: Directory.Cache }).catch(
      () => {},
    );
  };
  try {
    for (let offset = 0; offset < blob.size; offset += 65536) {
      if (!current()) throw Error("Playback source changed");
      const bytes = new Uint8Array(
        await blob.slice(offset, offset + 65536).arrayBuffer(),
      );
      const data = btoa(
        Array.from(bytes, (b) => String.fromCharCode(b)).join(""),
      );
      if (offset === 0)
        await Filesystem.writeFile({
          path,
          directory: Directory.Cache,
          data,
          recursive: true,
        });
      else
        await Filesystem.appendFile({ path, directory: Directory.Cache, data });
    }
    if (!blob.size || !current()) throw Error("Audio is empty or was replaced");
    return {
      url: Capacitor.convertFileSrc(
        (await Filesystem.getUri({ path, directory: Directory.Cache })).uri,
      ),
      dispose,
    };
  } catch (error) {
    await dispose();
    throw error;
  }
}
