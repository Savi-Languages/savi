// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
const mocks = vi.hoisted(() => ({
  summaries: vi.fn().mockResolvedValue([]),
  discard: vi.fn().mockResolvedValue(true),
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
          captureId: "current",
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
  episodeCache: {
    available: true,
    listDownloadedSummaries: mocks.summaries,
    removeDownload: mocks.discard,
  },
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
import EpisodeList, { EpisodeRows } from "./EpisodeList";
import { daemonApi } from "../lib/instances";
import { driveLibraryEpisode, type LibraryEpisode } from "../lib/driveLibrary";
import { configureEpisodeDownloads } from "../lib/episodeDownloads";
import { drainVocabularyRetirements } from "../lib/reviewRetirement";
afterEach(() => {
  cleanup();
  configureEpisodeDownloads(null);
  vi.restoreAllMocks();
  vi.clearAllMocks();
  mocks.summaries.mockResolvedValue([]);
  localStorage.clear();
});
async function showCopy(captureId?: string) {
  const id = "offline-episode";
  mocks.summaries.mockResolvedValue([{ id, captureId }]);
  render(<EpisodeList />);
  fireEvent.click(
    await screen.findByRole("button", {
      name: "Recording details for Offline episode · 日本語",
    }),
  );
  return within(screen.getByRole("dialog", { name: "Recording details" }));
}

it("keeps saved playback available until the computer returns", async () => {
  const { bumpLibrary } = await vi.importActual<
    typeof import("../lib/libraryRevision")
  >("../lib/libraryRevision");
  bumpLibrary();
  const saved = (await daemonApi.getEpisodes()).episodes;
  mocks.summaries.mockResolvedValue(saved);
  vi.spyOn(daemonApi, "getEpisodes").mockRejectedValueOnce(Error("offline"));
  render(<EpisodeList />);
  fireEvent.click(
    await screen.findByRole("button", {
      name: /Recording details for Offline episode/,
    }),
  );
  fireEvent.click(
    await screen.findByRole("button", { name: /Playback source/ }),
  );
  const picker = within(
    screen.getByRole("dialog", { name: "Playback source" }),
  );
  const option = (name: RegExp) =>
    picker.getByRole<HTMLButtonElement>("button", { name });
  expect(option(/^On device/).disabled).toBe(false);
  expect(option(/^Transcript only/).disabled).toBe(false);
  expect(option(/^Google Drive/).disabled).toBe(true);
  expect(option(/^Original capture/).disabled).toBe(true);
  expect(option(/^Original capture/).textContent).toMatch(/reconnect/i);
  fireEvent(window, new Event("online"));
  await waitFor(() => expect(option(/^Original capture/).disabled).toBe(false));
  expect(option(/^On device/).disabled).toBe(false);
  expect(mocks.discard).not.toHaveBeenCalled();
});

it("ignores a late offline fallback after a successful reconnect", async () => {
  const { bumpLibrary } = await vi.importActual<
    typeof import("../lib/libraryRevision")
  >("../lib/libraryRevision");
  bumpLibrary();
  const [saved] = (await daemonApi.getEpisodes()).episodes;
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  mocks.summaries.mockImplementation(async () => {
    await wait;
    return [{ ...saved, title: "Old copy" }];
  });
  vi.spyOn(daemonApi, "getEpisodes").mockRejectedValueOnce(Error("offline"));
  await act(async () => {
    render(<EpisodeList />);
  });
  expect(mocks.summaries).toHaveBeenCalled();
  mocks.summaries.mockResolvedValue([]);
  fireEvent(window, new Event("online"));
  const live = { name: /Recording details for Offline episode/ };
  await screen.findByRole("button", live);
  await act(async () => release());
  expect(screen.queryByRole("button", live)).toBeTruthy();
  expect(screen.queryByText(/Computer unavailable/)).toBeNull();
});

it("does not offer to remove another capture at a reused path", async () => {
  const details = await showCopy("earlier");
  expect(details.queryByText("Refresh local copy")).toBeNull();
  expect(details.getByText("Download for offline")).toBeDefined();
});

it("dismisses a removal when the saved revision changes", async () => {
  const episode = {
    id: "offline-episode",
    captureId: "current",
    title: "Offline episode",
    source: "daemon",
    lang: "ja",
    durationMs: 1000,
    lineCount: 1,
    createdAtMs: 5,
    takeCount: 1,
  } satisfies LibraryEpisode;
  mocks.summaries.mockResolvedValue([{ ...episode, createdAtMs: 4 }]);
  render(
    <EpisodeRows
      rows={[episode]}
      label={(ep) => ep.title}
      available={[]}
      remote={[]}
      onDeleted={vi.fn()}
    />,
  );
  fireEvent.click(
    await screen.findByRole("button", {
      name: /Recording details for Offline episode/,
    }),
  );
  const details = within(
    screen.getByRole("dialog", { name: "Recording details" }),
  );
  await details.findByText("Refresh local copy");
  fireEvent.click(details.getByRole("button", { name: /^Delete / }));
  await screen.findByText("Only remove the download");
  const { bumpLibrary } = await vi.importActual<
    typeof import("../lib/libraryRevision")
  >("../lib/libraryRevision");
  mocks.summaries.mockResolvedValue([
    { id: "offline-episode", captureId: "current", createdAtMs: 5 },
  ]);
  act(bumpLibrary);
  await waitFor(() =>
    expect(screen.queryByText("Only remove the download")).toBeNull(),
  );
  expect(mocks.discard).not.toHaveBeenCalled();
  expect(mocks.remove).not.toHaveBeenCalled();
});

it("closes a native removal if the saved Drive audio changes", async () => {
  const remove = vi.fn();
  configureEpisodeDownloads({
    has: async () => true,
    download: vi.fn(),
    remove,
  });
  const row = (audioRevision: string) => {
    const saved = {
      episodeId: "saved",
      title: "Offline episode",
      lang: "ja",
      captureId: "one",
      show: null,
      showId: null,
      audioFileId: "audio",
      sidecarFileId: "text",
      recapFileId: null,
      subtitlesFileId: null,
      durationMs: 1000,
      lineCount: 1,
      audioRevision,
    };
    return (
      <EpisodeRows
        rows={[driveLibraryEpisode(saved)]}
        label={(ep) => ep.title}
        available={[saved]}
        remote={[]}
        onDeleted={vi.fn()}
      />
    );
  };
  const view = render(row("A"));
  fireEvent.click(
    await screen.findByRole("button", {
      name: /Recording details for Offline episode/,
    }),
  );
  await screen.findAllByRole("button", {
    name: "Downloaded — Remove download",
  });
  fireEvent.click(screen.getByRole("button", { name: /^Delete / }));
  await screen.findByText("Only remove the download");
  view.rerender(row("A"));
  expect(screen.queryByText("Only remove the download")).toBeTruthy();
  view.rerender(row("B"));
  expect(screen.queryByText("Only remove the download")).toBeNull();
  expect(remove).not.toHaveBeenCalled();
});

it.each(["current", undefined])(
  "removes a matching or legacy copy using the selected identity (%s)",
  async (captureId) => {
    const details = await showCopy(captureId);
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    const [button] = await details.findAllByRole("button", {
      name: "Downloaded — Remove download",
    });
    try {
      mocks.summaries.mockResolvedValue([]);
      fireEvent.click(button);
    } finally {
      confirm.mockRestore();
    }
    expect(mocks.discard).toHaveBeenCalledWith(
      "offline-episode",
      "current",
      null,
    );
    await details.findByText("Download for offline");
  },
);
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
