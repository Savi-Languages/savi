// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
const mocks = vi.hoisted(() => ({
  remove: vi.fn().mockResolvedValue({}),
  settings: vi.fn().mockRejectedValue(Error("cloud offline")),
  request: vi.fn().mockRejectedValue(Error("cloud offline")),
}));
vi.mock("../lib/instances", () => ({
  api: {
    baseUrl: "https://test.invalid",
    token: "e30.eyJpc3MiOiJ0ZXN0Iiwic3ViIjoidXNlciJ9.test",
    getSettings: mocks.settings,
  },
  daemonApi: {
    hasBaseUrl: true,
    getEpisodes: async () => ({
      episodes: [
        {
          id: "offline-episode",
          title: "Offline episode",
          lang: "ja",
          durationMs: 1000,
          lineCount: 1,
        },
      ],
    }),
    deleteEpisode: mocks.remove,
  },
  drive: {},
  episodeCache: { listDownloaded: async () => [] },
}));
vi.mock("../lib/watchReview", () => ({ watchReviewRequest: mocks.request }));
vi.mock("../lib/audioSyncSettings", () => ({
  useAudioSync: () => ({ enabled: false }),
}));
vi.mock("../lib/appLang", async (original) => ({
  ...(await original<typeof import("../lib/appLang")>()),
  useAppLang: () => "ja",
}));
vi.mock("../lib/libraryRevision", async (original) => ({
  ...(await original<typeof import("../lib/libraryRevision")>()),
  bumpLibrary: vi.fn(),
}));
import EpisodeList from "./EpisodeList";
import { drainVocabularyRetirements } from "../lib/reviewRetirement";
afterEach(() => {
  cleanup();
  localStorage.clear();
});
it(
  "deletes a Japanese local episode through the real confirmation UI while " +
    "cloud settings are offline",
  async () => {
    const pending = () =>
      Object.keys(localStorage).filter(
        (key) =>
          key.startsWith("savi.review-retirement:") &&
          localStorage.getItem(key) === "pending",
      );
    const beforeRemoval = vi.fn();
    mocks.remove.mockImplementationOnce(async () => {
      beforeRemoval(pending());
      return {};
    });
    render(<EpisodeList onOpen={() => {}} onOpenTakes={() => {}} />);
    const recordingDetails = {
      name: "Recording details for Offline episode · 日本語",
    };
    fireEvent.click(await screen.findByRole("button", recordingDetails));
    const details = within(
      screen.getByRole("dialog", { name: "Recording details" }),
    );
    fireEvent.click(
      details.getByRole("button", {
        name: "Delete Offline episode from this device",
      }),
    );
    expect(mocks.remove).not.toHaveBeenCalled();
    fireEvent.click(
      screen.getByRole("button", { name: "Confirm deleting Offline episode" }),
    );
    await waitFor(() =>
      expect(mocks.remove).toHaveBeenCalledWith("offline-episode"),
    );
    await waitFor(() =>
      expect(screen.queryByRole("button", recordingDetails)).toBeNull(),
    );
    expect(mocks.settings).not.toHaveBeenCalled();
    await drainVocabularyRetirements().catch(() => {});
    expect(pending()).toHaveLength(1);
    expect(beforeRemoval).toHaveBeenCalledWith(pending());
  },
);
