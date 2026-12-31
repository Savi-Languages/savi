// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ApiError } from "../lib/api";
import { api } from "../lib/instances";
import * as routes from "../lib/navigation";
import { ReadingRepository } from "../lib/readingRepository";
import { emptyReadingProgress, readingSummary } from "../lib/reading";
import { clearPageSnapshots } from "../lib/usePageSnapshot";
import * as review from "../lib/watchReview";
import SavedPassages from "./SavedPassages";
import LibrarySearch from "./LibrarySearch";

vi.mock("../lib/appLang", () => ({ useAppLang: () => "ja" }));

const document = {
  id: "11111111-1111-4111-8111-111111111111",
  lang: "ja",
  author: "Fixture",
  title: "Garden",
  sentences: [{ text: "花。" }, { text: "空。" }, { text: "花。" }],
};
const record = {
  document,
  progress: { ...emptyReadingProgress(), bookmarks: [0, 2] },
  version: 1,
  updatedAtMs: 1,
};
const summary = readingSummary(record);
const available = {
  books: [summary],
  candidates: [],
  pending: 0,
  offline: false,
};
const cached = { record, pending: false };
const repo = ReadingRepository.prototype;
const select = (n: number) =>
  screen.findByRole("button", { name: new RegExp("Passage " + n) });
function openList() {
  const page = render(<SavedPassages />);
  fireEvent.click(screen.getByRole("button", { name: "Passages" }));
  return page;
}
function slowOpen() {
  let finish!: () => void;
  const promise = new Promise<typeof cached>((resolve) => {
    finish = () => resolve(cached);
  });
  const open = vi.mocked(repo.open).mockReturnValueOnce(promise);
  return {
    started: () => expect(open).toHaveBeenCalled(),
    finish: () => act(async () => finish()),
  };
}

beforeEach(() => {
  api.setToken("dev:sv84-read");
  vi.spyOn(review, "watchReviewRequest").mockResolvedValue({ items: [] });
  vi.spyOn(routes, "navigate").mockImplementation(() => {});
  vi.spyOn(repo, "list").mockResolvedValue(available);
  vi.spyOn(repo, "cachedRecord").mockResolvedValue(undefined);
  vi.spyOn(repo, "cachedDocument").mockResolvedValue(undefined);
  vi.spyOn(repo, "open").mockResolvedValue(cached);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  clearPageSnapshots();
  api.setToken("");
});

it("retries a missing source at the selected repeated passage", async () => {
  vi.mocked(repo.open).mockRejectedValueOnce(Error("Gone"));
  openList();
  const row = await select(3);
  fireEvent.click(row);
  expect((await screen.findByRole("alert")).textContent).toMatch(/retry/);
  expect(routes.navigate).not.toHaveBeenCalled();
  await act(async () => {
    fireEvent.click(row);
  });
  expect(routes.navigate).toHaveBeenCalledWith({
    page: "reading",
    bookId: document.id,
    encounter: expect.objectContaining({ index: 2, text: "花。" }),
  });
});

it("keeps the last passage selected during a slow download", async () => {
  const slow = slowOpen();
  openList();
  const first = await select(1);
  const third = await select(3);
  await act(async () => {
    fireEvent.click(first);
  });
  slow.started();
  await act(async () => {
    fireEvent.click(third);
  });
  await slow.finish();
  expect(routes.navigate).toHaveBeenCalledTimes(1);
  expect(routes.navigate).toHaveBeenCalledWith(
    expect.objectContaining({
      encounter: expect.objectContaining({ index: 2 }),
    }),
  );
});

it.each(["leave", "switch", "query"])(
  "stops a late open on %s",
  async (step) => {
    const slow = slowOpen();
    openList();
    const row = await select(1);
    await act(async () => {
      fireEvent.click(row);
    });
    slow.started();
    if (step === "leave")
      fireEvent.click(screen.getByRole("button", { name: "Words" }));
    if (step === "switch") api.setToken("dev:sv84-other");
    if (step === "query") {
      fireEvent.change(screen.getByRole("searchbox"), {
        target: { value: "another" },
      });
    }
    await slow.finish();
    expect(routes.navigate).not.toHaveBeenCalled();
  },
);

it("keeps offline titles searchable and retries the exact mark", async () => {
  vi.mocked(repo.list).mockResolvedValue({
    ...available,
    books: [],
    offline: true,
    onlineOnly: [summary],
  });
  vi.mocked(repo.open).mockRejectedValueOnce(Error("Offline"));
  openList();
  fireEvent.change(screen.getByRole("searchbox"), {
    target: { value: "garden" },
  });
  const row = await select(3);
  expect(row.textContent).toMatch(/online/i);
  expect(repo.open).not.toHaveBeenCalled();
  fireEvent.click(row);
  expect((await screen.findByRole("alert")).textContent).toMatch(/retry/);
  await act(async () => {
    fireEvent.click(row);
  });
  expect(routes.navigate).toHaveBeenCalledWith(
    expect.objectContaining({
      encounter: expect.objectContaining({ index: 2 }),
    }),
  );
});

it("clears the previous preview when library access is revoked", async () => {
  const view = openList();
  await select(1);
  view.unmount();
  let deny!: () => void;
  vi.mocked(repo.list).mockReturnValueOnce(
    new Promise((_, reject) => {
      deny = () => reject(new ApiError(403, "Denied"));
    }),
  );
  openList();
  await select(1);
  await act(async () => deny());
  expect(screen.queryByRole("button", { name: /Passage 1/ })).toBeNull();
  expect(screen.getByRole("alert").textContent).toMatch(/retry/);
  expect(repo.open).not.toHaveBeenCalled();
});

it("stops showing library search progress when access is denied", async () => {
  vi.mocked(repo.list).mockRejectedValueOnce(new ApiError(403, "Denied"));
  render(<LibrarySearch close={() => {}} />);
  await screen.findByText("Library search unavailable.");
  fireEvent.change(screen.getByRole("searchbox"), {
    target: { value: "Garden" },
  });
  expect(screen.queryByText("Searching on this device…")).toBeNull();
});

it.each(["book", "capture"])(
  "rejects a missing %s mark on retry",
  async (type) => {
    const source =
      type === "book"
        ? document
        : {
            ...document,
            origin: "device-capture" as const,
          };
    vi.mocked(repo.list).mockResolvedValue({
      ...available,
      books: [readingSummary({ ...record, document: source })],
    });
    const removed = {
      ...cached,
      record: {
        ...record,
        document: source,
        progress: { ...record.progress, bookmarks: [0] },
        version: 2,
      },
    };
    vi.mocked(repo.open).mockResolvedValue(removed);
    openList();
    const row = await select(3);
    await act(async () => {
      fireEvent.click(row);
    });
    expect(routes.navigate).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toMatch(/unavailable/i);
    // The repository retained the fetched record even though the open failed.
    vi.mocked(repo.cachedDocument).mockResolvedValue(source);
    vi.mocked(repo.cachedRecord).mockResolvedValue(removed.record);
    await act(async () => {
      fireEvent.click(row);
    });
    expect(routes.navigate).not.toHaveBeenCalled();
    vi.mocked(repo.open).mockResolvedValue({
      ...cached,
      record: { ...record, document: source, version: 3 },
    });
    await act(async () => {
      fireEvent.click(row);
    });
    expect(routes.navigate).toHaveBeenCalledTimes(1);
    expect(routes.navigate).toHaveBeenCalledWith(
      expect.objectContaining({
        encounter: expect.objectContaining({ index: 2 }),
      }),
    );
  },
);

it("opens independent capture marks on the same document", async () => {
  const capture = { ...document, origin: "device-capture" as const };
  vi.mocked(repo.list).mockResolvedValue({
    ...available,
    books: [readingSummary({ ...record, document: capture })],
  });
  vi.mocked(repo.cachedDocument).mockResolvedValue(capture);
  vi.mocked(repo.cachedRecord).mockResolvedValue({
    ...record,
    document: capture,
    progress: { ...record.progress, bookmarks: [0] },
  });
  openList();
  const row = await select(3);
  await act(async () => {
    fireEvent.click(row);
  });
  expect(repo.open).not.toHaveBeenCalled();
  expect(routes.navigate).toHaveBeenCalledWith(
    expect.objectContaining({
      encounter: expect.objectContaining({ index: 2 }),
    }),
  );
});

it("opens newer shelf marks against an older offline document", async () => {
  vi.mocked(repo.cachedDocument).mockResolvedValue(document);
  vi.mocked(repo.cachedRecord).mockResolvedValue({
    ...record,
    progress: { ...record.progress, bookmarks: [0] },
    version: 0,
  });
  openList();
  const row = await select(3);
  await act(async () => {
    fireEvent.click(row);
  });
  expect(repo.open).not.toHaveBeenCalled();
  expect(routes.navigate).toHaveBeenCalledWith(
    expect.objectContaining({
      encounter: expect.objectContaining({ index: 2 }),
    }),
  );
});
