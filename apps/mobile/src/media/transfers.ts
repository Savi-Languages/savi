import { Preferences } from "@capacitor/preferences";
import {
  driveLibraryEpisode,
  type LibraryEpisode,
} from "../../../../packages/ui/src/lib/driveLibrary";
import type { SavedEpisode } from "./saved";
import { episodeFiles, pathFor } from "./storage";

type Asset = ReturnType<typeof episodeFiles>[number];
type Files = Map<string, Asset>;
type Recordings = [string | null, Asset[]][];

function add(files: Files, assets: Asset[]) {
  for (const file of assets) files.set(JSON.stringify(file), file);
}

function uniqueFiles(entries: SavedEpisode[]) {
  const files: Files = new Map();
  for (const { episode } of entries)
    add(files, episodeFiles(driveLibraryEpisode(episode)));
  return files;
}

// Track ownership before the first byte arrives. A refresh may change every
// file ID. A different interrupted transfer can still use the same file.
export async function trackedFiles(entries: SavedEpisode[], owner: string) {
  const key = await pathFor("saved-transfers-v2", owner);
  const oldKey = await pathFor("saved-transfers-v1", owner);
  const { value } = await Preferences.get({ key });
  const old = value ? null : (await Preferences.get({ key: oldKey })).value;
  const files = uniqueFiles(entries);
  const groups = new Map<string | null, Files>();
  function record(id: string | null, assets: Asset[]) {
    const group = groups.get(id) ?? new Map<string, Asset>();
    add(group, assets);
    add(files, assets);
    groups.set(id, group);
  }
  if (value) {
    for (const [id, assets] of JSON.parse(value) as Recordings)
      record(id, assets);
  }
  // Older interrupted transfers have no capture ID. Count the bytes without
  // guessing which recording owns them. A successful save can retire them.
  if (old) {
    const unclaimed = (JSON.parse(old) as Asset[]).filter(
      (file) => !files.has(JSON.stringify(file)),
    );
    if (unclaimed.length) record(null, unclaimed);
  }

  async function write() {
    if (groups.size === 0) {
      if (old) await Preferences.remove({ key: oldKey });
      await Preferences.remove({ key });
      return;
    }
    const rows: Recordings = Array.from(groups, ([id, group]) => [
      id,
      [...group.values()],
    ]);
    await Preferences.set({ key, value: JSON.stringify(rows) });
    if (old) await Preferences.remove({ key: oldKey });
  }

  return {
    files,
    start(episodes: LibraryEpisode[]) {
      // Keep the old revisions of these captures discoverable until cleanup
      // finishes, even if the app stops after committing the new index.
      const ids = new Set(episodes.map((ep) => ep.drive!.captureId));
      for (const { episode } of entries)
        if (ids.has(episode.captureId))
          record(episode.captureId, episodeFiles(driveLibraryEpisode(episode)));
      for (const ep of episodes) record(ep.drive!.captureId, episodeFiles(ep));
      return write();
    },
    completed(episodes: LibraryEpisode[], committed: SavedEpisode[]) {
      const retained = uniqueFiles(committed);
      groups.delete(null);
      for (const ep of episodes) groups.delete(ep.drive!.captureId);
      for (const group of groups.values()) add(retained, [...group.values()]);
      return retained;
    },
    detach(id: string) {
      const removed = groups.get(id) ?? new Map<string, Asset>();
      const retained: Files = new Map();
      for (const { episode } of entries) {
        const files = episode.captureId === id ? removed : retained;
        add(files, episodeFiles(driveLibraryEpisode(episode)));
      }
      groups.delete(id);
      for (const group of groups.values()) add(retained, [...group.values()]);
      return { removed, retained };
    },
    finishRemoval: () => (value || old ? write() : undefined),
    finishSave: write,
  };
}
