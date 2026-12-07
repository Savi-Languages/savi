import { afterEach, expect, it, vi } from "vitest";
import { configureEpisodeDownloads } from "./episodeDownloads";
import {
  episodeByDriveFile,
  immersionLibrary,
  libraryListing,
} from "./immersion";
import type { DriveEpisode } from "./driveLibrary";

const meta = vi.hoisted(() => vi.fn());
vi.mock("./instances", () => ({
  daemonApi: { hasBaseUrl: false },
  drive: { getFileMeta: meta },
}));
vi.mock("./audioSyncSettings", () => ({
  getAudioSync: () => ({ enabled: false }),
  isAudioSyncLoadFailed: () => false,
}));
const saved: DriveEpisode = {
  captureId: "library-copy",
  episodeId: "Travel/S01E02",
  lang: "ja",
  title: "Arrival",
  lineCount: 12,
  durationMs: 42_000,
  show: "Travel",
  showId: "series",
  audioFileId: "downloaded-audio",
  sidecarFileId: "dialogue",
  subtitlesFileId: null,
  recapFileId: null,
};
function downloads(list: () => Promise<DriveEpisode[]>) {
  configureEpisodeDownloads({
    list,
    has: vi.fn(),
    download: vi.fn(),
    remove: vi.fn(),
  });
}
afterEach(() => {
  configureEpisodeDownloads(null);
  vi.clearAllMocks();
});

it("opens saved recordings and deep links without Drive", async () => {
  downloads(async () => [saved]);
  const practice = await immersionLibrary();
  expect(practice.episodes.map((ep) => ep.drive)).toEqual([saved]);
  expect(practice.warnings).toEqual([]);
  expect(await libraryListing()).toEqual({
    episodes: practice.episodes,
    complete: true,
  });
  expect((await episodeByDriveFile(saved.audioFileId))?.drive).toEqual(saved);
  expect(meta).not.toHaveBeenCalled();
});
it("distinguishes an unreadable download list from an empty one", async () => {
  downloads(async () => {
    throw Error("Device storage unavailable");
  });
  expect((await immersionLibrary()).warnings).toHaveLength(1);
  expect((await libraryListing()).complete).toBe(false);
});
