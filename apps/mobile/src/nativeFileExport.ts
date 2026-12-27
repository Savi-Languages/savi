import { Filesystem, Directory } from "@capacitor/filesystem";
import { Share } from "@capacitor/share";
import { Capacitor, registerPlugin } from "@capacitor/core";
import type { FileExport } from "../../../packages/ui/src/lib/fileExport";
const AndroidShare = registerPlugin<{
  shareFile(input: { url: string; mime: string; title: string }): Promise<void>;
}>("SaviShare");
/** Share copies live in the OS-evictable cache. A unique directory preserves
 * the learner's filename without allowing it to select a filesystem path. */
export async function nativeFileExport(file: FileExport): Promise<void> {
  if (!(await Share.canShare()).value)
    throw Error("File sharing is unavailable on this device.");
  const filename =
    file.filename.replace(/[\\/\x00-\x1f]/g, "_").slice(0, 180) ||
    "savi-export";
  const folder = "exports/" + crypto.randomUUID(),
    path = folder + "/" + filename;
  try {
    const prior = await Filesystem.readdir({
      path: "exports",
      directory: Directory.Cache,
    }).catch(() => ({ files: [] }));
    for (const entry of prior.files)
      if (entry.type === "directory" && entry.mtime < Date.now() - 86400_000)
        await Filesystem.rmdir({
          path: "exports/" + entry.name,
          directory: Directory.Cache,
          recursive: true,
        }).catch(() => {});
    for (
      let offset = 0;
      offset < Math.max(1, file.blob.size);
      offset += 65536
    ) {
      const bytes = new Uint8Array(
        await file.blob.slice(offset, offset + 65536).arrayBuffer(),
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
    const { uri } = await Filesystem.getUri({
      path,
      directory: Directory.Cache,
    });
    if (Capacitor.getPlatform() === "android")
      await AndroidShare.shareFile({
        url: uri,
        mime: file.mime,
        title: filename,
      });
    else
      await Share.share({
        title: filename,
        dialogTitle: "Save or share " + filename,
        files: [uri],
      });
  } catch (error) {
    await Filesystem.rmdir({
      path: folder,
      directory: Directory.Cache,
      recursive: true,
    }).catch(() => {});
    throw error;
  }
}
