// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  syncLoaded: true,
  syncFailed: false,
  listing: { episodes: [] as unknown[], complete: false },
  loadAudioSync: vi.fn(async () => {}),
  goBack: vi.fn(),
  navigate: vi.fn(),
  byDriveFile: vi.fn(async (_id: string): Promise<unknown> => null),
  listed: 0,
}));

vi.mock("../lib/audioSyncSettings", () => ({
  useAudioSyncLoaded: () => h.syncLoaded,
  useAudioSyncLoadFailed: () => h.syncFailed,
  loadAudioSync: h.loadAudioSync,
}));
vi.mock("../lib/instances", () => ({ api: {} }));
vi.mock("../lib/immersion", () => ({
  libraryListing: async () => {
    h.listed++;
    return h.listing;
  },
  episodeByDriveFile: (id: string) => h.byDriveFile(id),
}));
vi.mock("../lib/navigation", async (orig) => ({
  ...(await orig<typeof import("../lib/navigation")>()),
  goBack: h.goBack,
  navigate: h.navigate,
}));

import EpisodeResolver from "./EpisodeResolver";

const pending = {
  page: "relisten" as const,
  pendingEpisode: { token: "0123456789abcdef", view: "player" as const },
};
const flush = () =>
  act(async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
  });

beforeEach(() => {
  h.syncLoaded = true;
  h.syncFailed = false;
  h.listing = { episodes: [], complete: false };
  h.loadAudioSync.mockClear();
  h.goBack.mockClear();
  h.navigate.mockClear();
  h.byDriveFile.mockReset();
  h.byDriveFile.mockResolvedValue(null);
  h.listed = 0;
});
afterEach(cleanup);

describe("EpisodeResolver", () => {
  it(
    "Retry reloads a FAILED audio-sync " + "setting before listing again",
    async () => {
      // Restored tab on a flaky network: the settings load failed, so Drive
      // looks off and the listing is incomplete.
      h.syncFailed = true;
      render(<EpisodeResolver pending={pending} />);
      await flush();
      expect(screen.getByText("Couldn't load your library.")).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Retry" }));
      await flush();
      expect(h.loadAudioSync).toHaveBeenCalledTimes(1);
    },
  );

  it("Retry with settings already loaded just lists again", async () => {
    render(<EpisodeResolver pending={pending} />);
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await flush();
    expect(h.loadAudioSync).not.toHaveBeenCalled();
  });

  it(
    "Back is real Back (no duplicate history entry), " +
      "never a replace-navigate",
    async () => {
      render(<EpisodeResolver pending={pending} />);
      await flush();
      fireEvent.click(screen.getByRole("button", { name: "Back" }));
      expect(h.goBack).toHaveBeenCalledTimes(1);
      expect(h.navigate).not.toHaveBeenCalled();
    },
  );
});

describe("EpisodeResolver — episode links carrying a Drive file id", () => {
  const DRIVE_ID = "1AbCdEfGhIjKlMnOpQrStUvWxYz0123456";
  const drivePending = {
    page: "relisten" as const,
    pendingEpisode: { token: DRIVE_ID, view: "synthesis" as const },
  };
  const ep = {
    id: "Show/Ep",
    captureId: "cap",
    lang: "es",
    source: "drive",
    drive: { audioFileId: DRIVE_ID },
  };

  it(
    "opens the episode from its own files — no library listing, " +
      "no waiting for settings",
    async () => {
      h.syncLoaded = false; // the sync setting hasn't even loaded yet
      h.byDriveFile.mockResolvedValue(ep);
      render(<EpisodeResolver pending={drivePending} />);
      await flush();
      expect(h.byDriveFile).toHaveBeenCalledWith(DRIVE_ID);
      expect(h.listed).toBe(0);
      expect(h.navigate).toHaveBeenCalledWith(
        { page: "relisten", episode: ep, view: "synthesis" },
        { replace: true },
      );
    },
  );

  it(
    "falls back to the library listing " +
      "when the file can't be found that way",
    async () => {
      h.byDriveFile.mockRejectedValue(new Error("offline"));
      h.listing = { episodes: [], complete: true };
      render(<EpisodeResolver pending={drivePending} />);
      await flush();
      expect(h.listed).toBe(1);
      expect(
        screen.getByText("That episode isn't in your library."),
      ).toBeTruthy();
    },
  );

  it("old hashed links go straight to the listing", async () => {
    render(<EpisodeResolver pending={pending} />);
    await flush();
    expect(h.byDriveFile).not.toHaveBeenCalled();
    expect(h.listed).toBe(1);
  });
});
