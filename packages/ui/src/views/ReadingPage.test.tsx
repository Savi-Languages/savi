// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import {
  emptyReadingProgress,
  readingSummary,
  type ReadingRecord,
} from "../lib/reading";
import { routeToPath } from "../lib/navigation";
import type { ReadingCache, ReadingRepository } from "../lib/readingRepository";
import { clearPageSnapshots } from "../lib/usePageSnapshot";
import ReadingPage, { useReadingLibraryState } from "./ReadingPage";
function Library() {
  const state = useReadingLibraryState(true);
  return <ReadingPage {...state} />;
}

const makeRepository = vi.hoisted(() => vi.fn<() => ReadingRepository>());
vi.mock("../lib/readingRepository", () => ({
  readingAccountScope: () => "fixture",
  readingAccessDenied: () => false,
  ReadingRepository: class {
    constructor() {
      return makeRepository();
    }
  },
}));
vi.mock("../lib/appLang", () => ({ useAppLang: () => "ja" }));
vi.mock("./ReadingImport", () => ({ default: () => null }));
vi.mock("./ReadingAudioStatus", () => ({ default: () => null }));
afterEach(cleanup);

it("keeps focus when a book moves to Continue reading", async () => {
  clearPageSnapshots();
  const book = readingSummary({
    document: {
      id: "22222222-2222-4222-8222-222222222222",
      title: "Returning book",
      author: "",
      lang: "ja",
      sentences: [{ text: "雨。" }],
    },
    progress: emptyReadingProgress(),
    version: 1,
    updatedAtMs: 1,
  });
  type Shelf = Awaited<ReturnType<ReadingRepository["list"]>>;
  let finishRefresh!: (shelf: Shelf) => void;
  const refreshed = new Promise<Shelf>((resolve) => {
    finishRefresh = resolve;
  });
  const list: ReadingRepository["list"] = (onCached) => {
    onCached?.([book]);
    return refreshed;
  };
  makeRepository.mockReturnValue({ list } as ReadingRepository);
  const returnTarget = {
    current: routeToPath({ page: "reading", bookId: book.id }),
  };
  function ReturningLibrary() {
    const state = useReadingLibraryState(true);
    return <ReadingPage {...state} returnTarget={returnTarget} />;
  }
  render(<ReturningLibrary />);
  const row = await screen.findByRole("button", { name: /Returning book/ });
  await waitFor(() => expect(document.activeElement).toBe(row));
  await act(async () => {
    finishRefresh({
      books: [
        {
          ...book,
          progress: { ...book.progress, startedAtMs: 1, lastReadAtMs: 1 },
        },
      ],
      offline: false,
      pending: 0,
      candidates: [],
    });
  });
  const continued = screen.getByRole("button", { name: /Returning book/ });
  expect(continued).not.toBe(row);
  await waitFor(() => expect(document.activeElement).toBe(continued));
});

it.each([false, true])(
  "restores archived text and keeps an intervening checkpoint (%s)",
  async (interleave) => {
    const { ReadingRepository: Repository } = await vi.importActual<
      typeof import("../lib/readingRepository")
    >("../lib/readingRepository");
    const data = new Map<string, unknown>();
    const cache: ReadingCache = {
      get: async <T,>(key: string) => data.get(key) as T | undefined,
      all: async <T,>(prefix: string) =>
        [...data]
          .filter(([key]) => key.startsWith(prefix))
          .map(([, value]) => value as T),
      put: async (key, value) => {
        data.set(key, structuredClone(value));
      },
    };
    let remote: ReadingRecord = {
      document: {
        id: "11111111-1111-4111-8111-111111111111",
        title: "Archived fixture",
        author: "",
        lang: "ja",
        sentences: [{ text: "猫。" }, { text: "犬。" }],
      },
      progress: { ...emptyReadingProgress(), archived: true },
      version: 1,
      updatedAtMs: 1,
    };
    const request = async <T,>(path: string, method: string, body: unknown) => {
      if (!path) return { books: [readingSummary(remote)] } as T;
      if (method === "PUT") {
        remote = {
          ...remote,
          progress: (body as { progress: ReadingRecord["progress"] }).progress,
          version: remote.version + 1,
        };
      }
      return structuredClone(remote) as T;
    };
    const repo = new Repository("fixture", cache, request);
    const other = new Repository("fixture", cache, request);
    const id = remote.document.id;
    const open = repo.open.bind(repo);
    vi.spyOn(repo, "open").mockImplementationOnce(async () => {
      const snapshot = await open(id);
      if (interleave) {
        await other.save(
          id,
          {
            ...snapshot.record.progress,
            sentence: 1,
            audioMs: 4500,
            bookmarks: [1],
          },
          undefined,
          "checkpoint",
        );
      }
      return snapshot;
    });
    makeRepository.mockReturnValue(repo);
    render(<Library />);
    fireEvent.click(await screen.findByRole("button", { name: "Archived" }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Restore to library" }),
    );
    await waitFor(() => expect(remote.progress.archived).toBe(false));
    expect(remote.progress).toMatchObject(
      interleave
        ? { sentence: 1, audioMs: 4500, bookmarks: [1] }
        : { sentence: 0, audioMs: 0, bookmarks: [] },
    );
  },
);
