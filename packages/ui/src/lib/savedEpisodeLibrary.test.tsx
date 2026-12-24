// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, act } from "@testing-library/react";
vi.mock("./instances", () => ({
  daemonApi: { hasBaseUrl: false },
  drive: { listSaviFiles: vi.fn() },
}));
vi.mock("./audioSyncSettings", () => ({
  useAudioSync: () => ({ enabled: false }),
}));
vi.mock("./appLang", () => ({ useAppLang: () => "ja" }));
import { ShowLibraryProvider, useShowLibrary } from "./showLibrary";
import { configureEpisodeDownloads } from "./episodeDownloads";
import { bumpLibrary } from "./libraryRevision";
import type { DriveEpisode } from "./driveLibrary";
const ep = {
  captureId: "one",
  episodeId: "one",
  title: "Downloaded recording",
  lang: "ja",
} as DriveEpisode;
function Library() {
  const { shows, loading } = useShowLibrary();
  return (
    <div>
      {loading ? "Loading" : shows.map((s) => s.label).join(",") || "Empty"}
    </div>
  );
}
afterEach(() => {
  cleanup();
  configureEpisodeDownloads(null);
});
it(
  "shows native downloaded recordings when sync is disabled and refreshes " +
    "after removal",
  async () => {
    let episodes = [ep];
    configureEpisodeDownloads({
      list: async () => episodes,
      has: async () => true,
      download: async () => {},
      remove: async () => {},
    });
    render(<Library />);
    await screen.findByText("Downloaded recording");
    episodes = [];
    act(() => bumpLibrary());
    await screen.findByText("Empty");
  },
);
it(
  "ignores a saved-list response " + "after its library view unmounts",
  async () => {
    let finish!: (eps: DriveEpisode[]) => void;
    configureEpisodeDownloads({
      list: () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
      has: async () => true,
      download: async () => {},
      remove: async () => {},
    });
    const first = render(<Library />);
    await waitFor(() => expect(finish).toBeTypeOf("function"));
    first.unmount();
    configureEpisodeDownloads({
      list: async () => [],
      has: async () => false,
      download: async () => {},
      remove: async () => {},
    });
    render(<Library />);
    await screen.findByText("Empty");
    await act(async () => finish([ep]));
    expect(screen.queryByText("Downloaded recording")).toBeNull();
  },
);
it("shares one library refresh across every page-level consumer", async () => {
  const list = vi.fn().mockResolvedValue([ep]);
  configureEpisodeDownloads({
    list,
    has: async () => true,
    download: async () => {},
    remove: async () => {},
  });
  render(
    <ShowLibraryProvider>
      <Library />
      <Library />
    </ShowLibraryProvider>,
  );
  expect(await screen.findAllByText("Downloaded recording")).toHaveLength(2);
  expect(list).toHaveBeenCalledTimes(1);
});
