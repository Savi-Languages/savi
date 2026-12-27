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
  listing: { episodes: [] as unknown[], complete: false },
  goBack: vi.fn(),
  navigate: vi.fn(),
  byDriveFile: vi.fn(async (_id: string): Promise<unknown> => null),
  listed: 0,
}));

vi.mock("../lib/instances", async () => {
  const { ApiClient } = await import("../lib/api");
  return { api: new ApiClient({ defaultOrigin: "https://test.invalid" }) };
});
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
import {
  getAudioSync,
  loadAudioSync,
  resetAudioSync,
} from "../lib/audioSyncSettings";
import { api } from "../lib/instances";

const pending = {
  page: "relisten" as const,
  pendingEpisode: { token: "0123456789abcdef", view: "player" as const },
};
const flush = (ms = 0) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
const fetch = vi.fn<typeof globalThis.fetch>();

beforeEach(async () => {
  vi.useFakeTimers();
  fetch.mockReset();
  api.setToken("dev:resolver");
  api.setFetchFn(fetch);
  resetAudioSync();
  await loadAudioSync(api, Promise.resolve({ settings: {} }));
  h.listing = { episodes: [], complete: false };
  h.goBack.mockClear();
  h.navigate.mockClear();
  h.byDriveFile.mockReset();
  h.byDriveFile.mockResolvedValue(null);
  h.listed = 0;
});
afterEach(() => {
  cleanup();
  resetAudioSync();
  api.setToken("");
  vi.useRealTimers();
});

describe("EpisodeResolver", () => {
  it.each([null, "2"])(
    "Retry reloads audio sync with Retry-After %s",
    async (retryAfter) => {
      const headers = retryAfter ? { "Retry-After": retryAfter } : undefined;
      fetch
        .mockResolvedValueOnce(new Response(null, { status: 503, headers }))
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              settings: { audioSync: { value: { enabled: true } } },
            }),
          ),
        );
      await loadAudioSync(api);
      render(<EpisodeResolver pending={pending} />);
      await flush();
      expect(screen.getByText("Couldn't load your library.")).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Retry" }));
      await flush();
      if (retryAfter) {
        await flush(1999);
        expect(fetch).toHaveBeenCalledTimes(1);
        expect(h.listed).toBe(1);
        await flush(1);
      }
      expect(fetch).toHaveBeenCalledTimes(2);
      for (const [url, init] of fetch.mock.calls) {
        expect(String(url)).toBe("https://test.invalid/v2/settings");
        expect(init?.method ?? "GET").toBe("GET");
      }
      expect(getAudioSync().enabled).toBe(true);
      expect(h.listed).toBe(2);
    },
  );

  it("Retry with settings already loaded just lists again", async () => {
    render(<EpisodeResolver pending={pending} />);
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await flush();
    expect(fetch).not.toHaveBeenCalled();
    expect(h.listed).toBe(2);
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
      resetAudioSync();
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
