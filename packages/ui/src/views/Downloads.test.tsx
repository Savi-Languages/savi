// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import Downloads from "./Downloads";
import type { ReadingRepository } from "../lib/readingRepository";
import { bumpLibrary } from "../lib/libraryRevision";
import { clearPageSnapshots } from "../lib/usePageSnapshot";

const state = vi.hoisted(() => ({
  owner: "one",
  revision: 5,
  saved: 4,
  listing: vi.fn(),
  open: vi.fn(),
  save: vi.fn(),
  remove: vi.fn(),
}));
const recording = (createdAtMs: number) => ({
  id: "episode",
  captureId: "capture",
  source: "daemon",
  lang: "ja",
  title: "Practice",
  createdAtMs,
  lineCount: 2,
  durationMs: 6000,
});
vi.mock("../lib/appLang", () => ({ useAppLang: () => "ja" }));
vi.mock("../lib/readingRepository", () => ({
  readingAccountScope: () => state.owner,
}));
vi.mock("../lib/episodeReadingLibrary", () => ({
  loadReadingCatalog: async () => ({
    episodes: [recording(state.revision)],
    remote: [],
    warnings: [],
  }),
}));
vi.mock("../lib/instances", () => ({
  episodeCache: {
    available: true,
    listDownloadedSummaries: async () => {
      await state.listing();
      return state.saved ? [recording(state.saved)] : [];
    },
    downloadEpisode: state.save,
    removeDownload: state.remove,
  },
}));
vi.mock("../lib/navigation", () => ({ navigate: state.open, goBack: vi.fn() }));
vi.mock("./OfflineMix", () => ({ default: () => null }));
vi.mock("./ShowArtwork", () => ({ default: () => null }));

const view = () => (
  <Downloads
    repository={{ scope: state.owner } as ReadingRepository}
    local={new Set<string>()}
    books={[]}
    problem=""
    loading={false}
  />
);
const button = (name: string | RegExp) => screen.getByRole("button", { name });
async function failUpdate(error: unknown) {
  state.save.mockRejectedValueOnce(error).mockImplementationOnce(async () => {
    state.saved = state.revision;
  });
  const page = render(view());
  fireEvent.click(await screen.findByText("Update copy"));
  await screen.findByRole("alert");
  return page;
}
beforeEach(() => {
  state.owner = "one";
  state.revision = 5;
  state.saved = 4;
  vi.resetAllMocks();
  clearPageSnapshots();
});
afterEach(cleanup);

it.each([
  new DOMException("Full", "QuotaExceededError"),
  { code: "ENOSPC" },
  Error("No space left on device"),
])("explains storage pressure and retries the failed update", async (e) => {
  await failUpdate(e);
  const alert = screen.getByRole("alert");
  expect(alert.textContent).toMatch(/free up space/i);
  fireEvent.click(button(/Practice/));
  expect(state.open).toHaveBeenCalledWith(
    expect.objectContaining({
      episode: expect.objectContaining({ createdAtMs: 4, playback: "saved" }),
    }),
  );
  fireEvent.click(within(alert).getByRole("button", { name: /Retry/ }));
  await waitFor(() => expect(state.save).toHaveBeenCalledTimes(2));
  expect(state.save.mock.calls).toEqual([
    ["episode", "capture", 5],
    ["episode", "capture", 5],
  ]);
  await waitFor(() => expect(screen.queryByText("Update copy")).toBeNull());
  expect(state.remove).not.toHaveBeenCalled();
});

it("retries a failed connection without removing the old copy", async () => {
  await failUpdate(Error("offline"));
  expect(screen.getByRole("alert").textContent).toMatch(/connection/i);
  fireEvent.click(button(/Retry/));
  await waitFor(() => expect(state.save).toHaveBeenCalledTimes(2));
  expect(state.remove).not.toHaveBeenCalled();
});

it("clears retries on a change of profile or library revision", async () => {
  const page = await failUpdate(Error("offline"));
  state.owner = "two";
  page.rerender(view());
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  expect(state.save).toHaveBeenCalledTimes(1);
  state.save.mockReset().mockRejectedValue(Error("offline"));
  fireEvent.click(await screen.findByText("Update copy"));
  await screen.findByRole("alert");
  state.revision++;
  act(bumpLibrary);
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  expect(state.save).toHaveBeenCalledTimes(1);
});

it("revalidates a cached listing before allowing an update", async () => {
  const first = render(view());
  await screen.findByText("Update copy");
  first.unmount();
  let finish!: () => void;
  state.listing.mockReturnValueOnce(
    new Promise<void>((resolve) => {
      finish = resolve;
    }),
  );
  state.save.mockRejectedValueOnce({ code: "ENOSPC" });
  render(view());
  fireEvent.click(button("Update copy"));
  expect(state.save).not.toHaveBeenCalled();
  fireEvent.click(button(/Practice/));
  expect(state.open).toHaveBeenCalledOnce();
  await act(async () => finish());
  fireEvent.click(button("Update copy"));
  expect((await screen.findByRole("alert")).textContent).toMatch(/space/i);
});

it("confirms the saved revision independently of the new one", async () => {
  render(view());
  fireEvent.click(await screen.findByText("Remove download"));
  const dialog = screen.getByRole("dialog");
  expect(dialog.textContent).toMatch(/original recording stays/);
  expect(state.remove).not.toHaveBeenCalled();
  fireEvent.click(within(dialog).getByText("Remove download"));
  expect(state.remove).toHaveBeenCalledWith("episode", "capture", 4);
  expect(state.save).not.toHaveBeenCalled();
});
