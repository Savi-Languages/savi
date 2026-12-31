// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api, positions, queue } from "../lib/instances";
import {
  IndexedReadingCache,
  ReadingRepository,
} from "../lib/readingRepository";
import { emptyReadingProgress, type ReadingDocument } from "../lib/reading";
import { startProgressSync, syncAccountProgress } from "../lib/accountProgress";
import { resetTranscriptSync } from "../lib/transcriptSyncSettings";
import ProgressSyncPanel from "./ProgressSyncPanel";

const doc: ReadingDocument = {
  id: "11111111-1111-4111-8111-111111111111",
  title: "Test",
  lang: "ja",
  author: "",
  sentences: [{ text: "雨。" }, { text: "晴れ。" }],
};
const edit = { ...emptyReadingProgress(), sentence: 1, bookmarks: [1] };
const disk = new Map<string, unknown>();
const headers = { "content-type": "application/json" };
const response = (body: unknown) =>
  new Response(JSON.stringify(body), { headers });

beforeEach(() => {
  api.setToken("dev:learner");
  positions.setUser("learner");
  const cache = IndexedReadingCache.prototype;
  vi.spyOn(cache, "keys").mockImplementation(async (prefix) =>
    [...disk.keys()].filter((key) => key.startsWith(prefix)),
  );
  vi.spyOn(cache, "get").mockImplementation(async (key) => disk.get(key));
  vi.spyOn(cache, "putMany").mockImplementation(async (entries) => {
    for (const [key, value] of entries) disk.set(key, structuredClone(value));
  });
  vi.spyOn(cache, "all").mockImplementation(async <T,>(prefix: string) =>
    [...disk].filter(([key]) => key.startsWith(prefix)).map(([, v]) => v as T),
  );
  vi.spyOn(queue, "drain").mockResolvedValue({ posted: 0, remaining: 0 });
  vi.spyOn(queue, "count").mockResolvedValue(0);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  resetTranscriptSync();
  api.setToken("");
  positions.setUser(null);
  disk.clear();
  localStorage.clear();
});

it("Sync now excludes private captures", async () => {
  const phone = new ReadingRepository();
  const post = vi.spyOn(api, "fetchRaw").mockRejectedValue(Error("offline"));
  await phone.add(doc);
  await phone.save(doc.id, edit, true);
  await phone.add({
    ...doc,
    origin: "device-capture",
    id: "22222222-2222-4222-8222-222222222222",
  });
  vi.spyOn(api, "getSettings").mockRejectedValue(Error("no settings"));
  const put = vi
    .spyOn(api, "putPlaybackPosition")
    .mockRejectedValueOnce(Error("offline"))
    .mockImplementation(async (_key, row) => row);
  positions.save("episode", 15_000);
  render(<ProgressSyncPanel />);
  await screen.findByText(/1 book · 1 playback position/);
  expect(screen.getByText(/1 captured reading/)).toBeTruthy();
  post
    .mockReset()
    .mockResolvedValueOnce(
      response({
        document: doc,
        progress: emptyReadingProgress(),
        version: 1,
      }),
    )
    .mockResolvedValueOnce(
      response({ document: doc, progress: edit, version: 2 }),
    );
  fireEvent.click(screen.getByRole("button", { name: "Sync now" }));
  await screen.findByText("No changes waiting to upload.");
  expect(screen.getByText(/1 captured reading/)).toBeTruthy();
  expect(post).toHaveBeenCalledTimes(2);
  expect(JSON.parse(String(post.mock.calls[1][1]?.body)).progress).toEqual(
    edit,
  );
  expect(put).toHaveBeenCalledTimes(2);
  expect(queue.drain).toHaveBeenCalledOnce();
});

it("retries on startup and coalesces reconnect with resume", async () => {
  const request = vi.spyOn(api, "fetchRaw").mockRejectedValue(Error("offline"));
  await new ReadingRepository().add(doc);
  vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  const stop = startProgressSync();
  try {
    await syncAccountProgress();
    expect(queue.drain).toHaveBeenCalledOnce();
    expect(request).toHaveBeenCalledTimes(2);
    request
      .mockReset()
      .mockResolvedValueOnce(
        response({
          document: doc,
          progress: edit,
          version: 2,
        }),
      )
      .mockResolvedValueOnce(
        response({
          document: doc,
          progress: edit,
          version: 3,
        }),
      );
    window.dispatchEvent(new Event("online"));
    document.dispatchEvent(new Event("visibilitychange"));
    await waitFor(() => expect(queue.drain).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(request).toHaveBeenCalledTimes(2));
    expect(await new ReadingRepository().pendingChanges()).toEqual([]);
  } finally {
    stop();
  }
});

it("a failed queue does not block other progress", async () => {
  vi.mocked(queue.drain).mockRejectedValue(Error("offline"));
  vi.mocked(queue.count).mockResolvedValue(2);
  const playback = vi.spyOn(positions, "retryPending");
  render(<ProgressSyncPanel />);
  fireEvent.click(screen.getByRole("button", { name: "Sync now" }));
  await screen.findByText(/Sync couldn’t finish/);
  expect(screen.getByText(/2 study events/)).toBeTruthy();
  expect(playback).toHaveBeenCalledOnce();
});

it("reports listening events that need repair", async () => {
  vi.mocked(queue.drain).mockResolvedValue({
    posted: 1,
    remaining: 1,
    conflicts: 1,
  });
  vi.mocked(queue.count).mockResolvedValue(1);
  render(<ProgressSyncPanel />);
  fireEvent.click(await screen.findByRole("button", { name: /Sync now/ }));
  expect(await screen.findByText(/needs sync repair/)).toBeTruthy();
});

it("reports a retained episode rating after other work syncs", async () => {
  vi.mocked(queue.drain).mockResolvedValue({
    posted: 2,
    remaining: 1,
    gradeConflicts: 1,
  });
  vi.mocked(queue.count).mockResolvedValue(1);
  render(<ProgressSyncPanel />);
  fireEvent.click(await screen.findByRole("button", { name: /Sync now/ }));
  const message = await screen.findByText(/1 episode rating/);
  expect(message.textContent).toContain("on this device");
  expect(message.textContent).not.toContain("unreachable");
});

it("hides pending books after switching accounts offline", async () => {
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  vi.spyOn(api, "fetchRaw").mockRejectedValue(Error("offline"));
  await new ReadingRepository().add(doc);
  const view = render(<ProgressSyncPanel />);
  await screen.findByText("Waiting to sync · 1 book");

  api.setToken("dev:other-learner");
  positions.setUser("other-learner");
  view.rerender(<ProgressSyncPanel />);
  expect(screen.queryByText("Waiting to sync · 1 book")).toBeNull();
  await screen.findByText("No changes waiting to upload.");

  api.setToken("dev:learner");
  positions.setUser("learner");
  view.rerender(<ProgressSyncPanel />);
  await screen.findByText("Waiting to sync · 1 book");
});
