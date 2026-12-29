import {
  driveLibraryEpisode,
  episodeKey,
  type LibraryEpisode,
  type DriveEpisode,
} from "./driveLibrary";
import type { EpisodeSummary } from "./types";

function changed(a: DriveEpisode, b: DriveEpisode) {
  return (
    a.audioFileId !== b.audioFileId ||
    a.sidecarFileId !== b.sidecarFileId ||
    a.recapFileId !== b.recapFileId ||
    (!!b.audioRevision && a.audioRevision !== b.audioRevision) ||
    (!!b.sidecarRevision && a.sidecarRevision !== b.sidecarRevision) ||
    (!!b.recapRevision && a.recapRevision !== b.recapRevision)
  );
}

export function downloadChoices(
  library: LibraryEpisode[],
  remote: DriveEpisode[],
  cached: EpisodeSummary[],
  pinned: DriveEpisode[],
) {
  const live = new Map(remote.map((ep) => [ep.captureId, ep]));
  const catalog = new Map(library.map((ep) => [episodeKey(ep), ep]));
  const copies = new Map<string, LibraryEpisode>();
  for (const item of pinned) {
    copies.set(item.captureId, driveLibraryEpisode(item));
  }
  for (const item of cached) {
    copies.set(episodeKey(item), { ...item, source: "daemon" });
  }
  for (const [id, copy] of copies) if (!catalog.has(id)) catalog.set(id, copy);
  return Array.from(catalog, ([id, item]) => {
    const saved = copies.get(id);
    const current = live.get(id);
    let update: LibraryEpisode | undefined;
    if (saved?.drive && current && changed(saved.drive, current))
      update = driveLibraryEpisode(current);
    if (
      saved?.source === "daemon" &&
      item.source === "daemon" &&
      saved.createdAtMs &&
      item.createdAtMs &&
      item.createdAtMs !== saved.createdAtMs
    )
      update = item;
    const ep: LibraryEpisode = saved ? { ...saved, playback: "saved" } : item;
    return { ep, id, copy: !!saved, update };
  });
}
