import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api, daemonApi, drive } from "./instances";
import { bumpLibrary } from "./libraryRevision";
import { clearRelistenCatalog, loadShow, loadShows } from "./relistenCatalog";

const audio = {
  id: "file",
  name: "a.m4a",
  parents: ["folder"],
  appProperties: {
    saviCaptureId: "capture",
    saviLang: "ja",
    saviType: "audio" as const,
    saviShow: "Series",
    saviShowId: "show-id",
    saviEpisodeId: "Series/One",
  },
};
const sidecar = {
  ...audio,
  id: "sidecar",
  appProperties: { ...audio.appProperties, saviType: "sidecar" as const },
};

beforeEach(() => {
  api.setToken("dev:one");
  daemonApi.setBaseUrl("");
  vi.spyOn(drive, "listSaviFiles").mockRejectedValue(Error("no bulk reads"));
});
afterEach(() => {
  clearRelistenCatalog();
  vi.restoreAllMocks();
  daemonApi.setBaseUrl("");
  api.setToken("");
});

it("reuses the shelf and scopes each show", async () => {
  const recent = vi
    .spyOn(drive, "recentRecordingAudio")
    .mockResolvedValueOnce({ files: [audio], nextPageToken: "2" })
    .mockResolvedValue({ files: [audio] });
  const files = vi
    .spyOn(drive, "listShowFiles")
    .mockResolvedValue([audio, sidecar]);
  const [first, again] = await Promise.all([
    loadShows("ja", true),
    loadShows("ja", true),
  ]);
  expect(again).toBe(first);
  expect(recent).toHaveBeenCalledTimes(1);
  expect(recent).toHaveBeenCalledWith("ja", 24, undefined);
  expect(files).not.toHaveBeenCalled();
  expect((await loadShow("show-id", "ja"))[0].sidecarFileId).toBe("sidecar");
  await loadShow("show-id", "ja");
  expect(files).toHaveBeenCalledOnce();
  expect(files).toHaveBeenCalledWith(
    "show-id",
    "Series",
    ["folder"],
    ["capture"],
  );
  expect(await loadShows("ja", true)).toBe(first);
  const next = await loadShows("ja", true, "more");
  expect(recent).toHaveBeenLastCalledWith("ja", 24, "2");
  expect(next.rows).toHaveLength(1);
  expect(next.next).toEqual({});
  expect(drive.listSaviFiles).not.toHaveBeenCalled();
  bumpLibrary();
  await loadShows("ja", true);
  expect(recent).toHaveBeenCalledTimes(3);
});

it("never reuses the previous account or language", async () => {
  const recent = vi
    .spyOn(drive, "recentRecordingAudio")
    .mockResolvedValueOnce({ files: [audio] })
    .mockResolvedValue({ files: [] });
  expect((await loadShows("ja", true)).rows).toHaveLength(1);
  api.setToken("dev:two");
  expect((await loadShows("ja", true)).rows).toEqual([]);
  await loadShows("es", true);
  expect(recent).toHaveBeenCalledTimes(3);
});

it("retries a failed page without losing prior rows", async () => {
  const recent = vi
    .spyOn(drive, "recentRecordingAudio")
    .mockResolvedValueOnce({ files: [audio], nextPageToken: "2" })
    .mockRejectedValueOnce(Error("offline"))
    .mockResolvedValue({ files: [] });
  await loadShows("ja", true);
  const fail = await loadShows("ja", true, "more");
  expect(fail.rows).toHaveLength(1);
  expect(fail.failed.drive).toBe("2");
  const retry = await loadShows("ja", true, "retry");
  expect(recent).toHaveBeenLastCalledWith("ja", 24, "2");
  expect(retry.failed).toEqual({});
});

it("stops cycling cursors even when recordings repeat", async () => {
  const recent = vi
    .spyOn(drive, "recentRecordingAudio")
    .mockResolvedValueOnce({ files: [audio], nextPageToken: "A" })
    .mockResolvedValueOnce({ files: [], nextPageToken: "B" })
    .mockResolvedValue({ files: [audio], nextPageToken: "A" });
  await loadShows("ja", true);
  await loadShows("ja", true, "more");
  const last = await loadShows("ja", true, "more");
  expect(last.rows).toHaveLength(1);
  expect(last.next).toEqual({});
  expect(await loadShows("ja", true, "more")).toBe(last);
  expect(recent).toHaveBeenCalledTimes(3);
});

it("keeps independent cursors when only one source retries", async () => {
  daemonApi.setBaseUrl("http://127.0.0.1:1234");
  const desktop = vi
    .spyOn(daemonApi, "recentRecordings")
    .mockResolvedValueOnce({ episodes: [], next: "page2" })
    .mockResolvedValue({ episodes: [], next: null });
  const remote = vi
    .spyOn(drive, "recentRecordingAudio")
    .mockRejectedValueOnce(Error("offline"))
    .mockResolvedValueOnce({ files: [audio], nextPageToken: "page2" })
    .mockResolvedValue({ files: [] });
  const partial = await loadShows("ja", true);
  expect(partial.failed).toEqual({ drive: "" });
  const retry = await loadShows("ja", true, "retry");
  expect(desktop).toHaveBeenCalledOnce();
  expect(retry.next).toEqual({ drive: "page2", desktop: "page2" });
  const last = await loadShows("ja", true, "more");
  expect(remote).toHaveBeenLastCalledWith("ja", 24, "page2");
  expect(desktop).toHaveBeenLastCalledWith("ja", 24, "page2");
  expect(last.next).toEqual({});
  expect(last.rows).toHaveLength(1);
});
