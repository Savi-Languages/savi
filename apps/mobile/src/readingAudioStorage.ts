import { Directory, Filesystem } from "@capacitor/filesystem";
import { Preferences } from "@capacitor/preferences";
import type {
  ReadingAudioStorage,
  StoredReadingAudio,
} from "../../../packages/ui/src/lib/readingRepository";

type AudioMetadata = {
  path: string;
  bytes: number;
  type: string;
};

async function identity(scope: string, id: string): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify([scope, id]));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

async function metadataKey(scope: string, id: string): Promise<string> {
  return "reading-audio-v1:" + (await identity(scope, id));
}

async function metadata(
  scope: string,
  id: string,
): Promise<AudioMetadata | undefined> {
  const { value } = await Preferences.get({
    key: await metadataKey(scope, id),
  });
  if (!value) return undefined;
  try {
    const parsed = JSON.parse(value) as AudioMetadata;
    return typeof parsed.path === "string" &&
      Number.isFinite(parsed.bytes) &&
      parsed.bytes > 0 &&
      typeof parsed.type === "string"
      ? parsed
      : undefined;
  } catch {
    return undefined;
  }
}

function asBlob(audio: Blob | StoredReadingAudio): Blob {
  return audio instanceof Blob
    ? audio
    : new Blob([audio.bytes], { type: audio.type });
}

function encode(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function decode(data: string): Uint8Array {
  const binary = atob(data);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

async function verified(
  scope: string,
  id: string,
): Promise<AudioMetadata | undefined> {
  const saved = await metadata(scope, id);
  if (!saved) return undefined;
  try {
    const stat = await Filesystem.stat({
      path: saved.path,
      directory: Directory.Data,
    });
    return stat.size === saved.bytes ? saved : undefined;
  } catch {
    return undefined;
  }
}

export const mobileReadingAudioStorage: ReadingAudioStorage = {
  async has(scope, id) {
    return Boolean(await verified(scope, id));
  },

  async write(scope, id, audio) {
    const blob = asBlob(audio);
    if (blob.size <= 0) throw Error("Audiobook audio is empty.");
    const key = await metadataKey(scope, id);
    const previous = await metadata(scope, id);
    const folder = "reading-audio/" + (await identity(scope, id));
    const name = crypto.randomUUID();
    const partial = `${folder}/${name}.partial`;
    const finalPath = `${folder}/${name}`;
    let renamed = false;
    try {
      await Filesystem.mkdir({
        path: folder,
        directory: Directory.Data,
        recursive: true,
      }).catch(() => {});
      for (let offset = 0; offset < blob.size; offset += 65_536) {
        const data = encode(
          new Uint8Array(
            await blob.slice(offset, offset + 65_536).arrayBuffer(),
          ),
        );
        if (offset === 0)
          await Filesystem.writeFile({
            path: partial,
            directory: Directory.Data,
            data,
            recursive: true,
          });
        else
          await Filesystem.appendFile({
            path: partial,
            directory: Directory.Data,
            data,
          });
      }
      const stat = await Filesystem.stat({
        path: partial,
        directory: Directory.Data,
      });
      if (stat.size !== blob.size)
        throw Error("The persistent audiobook copy is incomplete.");
      await Filesystem.rename({
        from: partial,
        to: finalPath,
        directory: Directory.Data,
      });
      renamed = true;
      const next: AudioMetadata = {
        path: finalPath,
        bytes: blob.size,
        type: blob.type || "application/octet-stream",
      };
      await Preferences.set({ key, value: JSON.stringify(next) });
      if (previous?.path && previous.path !== finalPath)
        await Filesystem.deleteFile({
          path: previous.path,
          directory: Directory.Data,
        }).catch(() => {});
    } catch (error) {
      await Filesystem.deleteFile({
        path: renamed ? finalPath : partial,
        directory: Directory.Data,
      }).catch(() => {});
      throw error;
    }
  },

  async read(scope, id) {
    const saved = await verified(scope, id);
    if (!saved) return undefined;
    const { data } = await Filesystem.readFile({
      path: saved.path,
      directory: Directory.Data,
    });
    if (typeof data !== "string") return data;
    return new Blob([decode(data)], { type: saved.type });
  },

  async source(scope, id) {
    const saved = await verified(scope, id);
    if (!saved) return undefined;
    const { uri } = await Filesystem.getUri({
      path: saved.path,
      directory: Directory.Data,
    });
    // Playback is owned by AVPlayer/Media3, not by a WebView <audio> element.
    // Give the native service its real sandbox URI; Capacitor's converted
    // localhost URL is only meaningful inside the WebView server.
    return { url: uri, type: saved.type };
  },

  async remove(scope, id) {
    const key = await metadataKey(scope, id);
    const saved = await metadata(scope, id);
    if (saved)
      await Filesystem.deleteFile({
        path: saved.path,
        directory: Directory.Data,
      }).catch(() => {});
    await Preferences.remove({ key });
  },
};
