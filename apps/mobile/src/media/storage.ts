import { registerPlugin } from "@capacitor/core";
import { Preferences } from "@capacitor/preferences";
import type {
  DriveEpisode,
  LibraryEpisode,
} from "../../../../packages/ui/src/lib/driveLibrary";
import { api } from "@savi/ui";
import { accountSubject } from "../../../../packages/ui/src/lib/accountSubject";

const media = registerPlugin<{
  inspectFile(input: { url: string }): Promise<{ bytes: number; md5: string }>;
}>("SaviMedia");
export async function inspectFile(uri: string, revision?: string) {
  const result = await media.inspectFile({ url: uri });
  if (result.bytes <= 0) throw Error("The downloaded file is empty");
  if (
    revision &&
    /^[a-f0-9]{32}$/i.test(revision) &&
    result.md5.toLowerCase() !== revision.toLowerCase()
  )
    throw Error(
      "The downloaded file does not match Drive. It may have changed; " +
        "refresh the library and try again.",
    );
  return result.bytes;
}

export async function pathFor(
  fileId: string,
  owner = accountSubject(api.token),
) {
  const bytes = new TextEncoder().encode(JSON.stringify([owner, fileId]));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return (
    "media/" +
    Array.from(new Uint8Array(digest), (b) =>
      b.toString(16).padStart(2, "0"),
    ).join("")
  );
}

export const libraryCache = {
  scope: () => accountSubject(api.token),
  async read(owner: string): Promise<DriveEpisode[]> {
    const key = await pathFor("library", owner);
    const { value } = await Preferences.get({ key });
    return value ? JSON.parse(value) : [];
  },
  async write(episodes: DriveEpisode[], owner: string): Promise<void> {
    const key = await pathFor("library", owner);
    await Preferences.set({ key, value: JSON.stringify(episodes) });
  },
};

export async function mediaPath(
  fileId: string,
  extension: string,
  revision?: string,
  owner = accountSubject(api.token),
) {
  const folder = await pathFor(fileId, owner);
  const version = await pathFor(
    JSON.stringify([fileId, revision ?? "legacy"]),
    owner,
  );
  return folder + "/" + version.slice(version.lastIndexOf("/") + 1) + extension;
}
export function episodeFiles(
  ep: LibraryEpisode,
): [string, ".m4a" | ".json", string | undefined][] {
  if (!ep.drive) throw Error("Sync this recording before downloading it");
  return [
    [ep.drive.audioFileId, ".m4a", ep.drive.audioRevision],
    [ep.drive.sidecarFileId, ".json", ep.drive.sidecarRevision],
    ...(ep.drive.recapFileId
      ? [
          [ep.drive.recapFileId, ".m4a", ep.drive.recapRevision] as [
            string,
            ".m4a",
            string | undefined,
          ],
        ]
      : []),
  ];
}
