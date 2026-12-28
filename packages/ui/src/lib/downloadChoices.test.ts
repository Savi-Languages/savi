import { expect, it } from "vitest";
import { downloadChoices } from "./downloadChoices";
import { driveLibraryEpisode, type DriveEpisode } from "./driveLibrary";

const ep = {
  captureId: "one",
  episodeId: "show/1",
  audioFileId: "file",
  sidecarFileId: "captions",
  title: "First",
  audioRevision: "old",
  lineCount: 1,
  durationMs: 500,
} as DriveEpisode;

it("plays the saved version and refreshes only from a live listing", () => {
  const newer = { ...ep, audioRevision: "new" };
  const catalog = [driveLibraryEpisode(newer)];
  const choices = downloadChoices(catalog, [newer], [], [ep]);
  expect(choices).toHaveLength(1);
  expect(choices[0].ep.drive).toEqual(ep);
  expect(choices[0].ep.playback).toBe("saved");
  expect(choices[0].update?.drive).toBe(newer);
  expect(downloadChoices(catalog, [], [], [ep])[0].update).toBeUndefined();
  expect(downloadChoices([], [], [], [ep])[0].copy).toBe(true);
});

it("shows new items and keeps distinct captures at the same path", () => {
  const original = { ...driveLibraryEpisode(ep), source: "daemon" as const };
  const second = { ...original, captureId: "two" };
  const rows = downloadChoices([original, second], [], [original], []);
  expect(rows.map((row) => row.copy)).toEqual([true, false]);
  expect(rows[1].ep.captureId).toBe("two");
});

it("detects a replaced transcript or recap even with identical audio", () => {
  for (const key of ["sidecarFileId", "recapFileId", "sidecarRevision"]) {
    const next = { ...ep, [key]: "changed" };
    const rows = downloadChoices([], [next], [], [ep]);
    expect(rows[0].update?.drive).toEqual(next);
  }
});

it("compares desktop revision stamps, not estimated audio lengths", () => {
  const saved = {
    ...driveLibraryEpisode(ep),
    source: "daemon" as const,
    drive: undefined,
    createdAtMs: 4,
  };
  const live = { ...saved, durationMs: 555 };
  const rows = (createdAtMs: number) =>
    downloadChoices([{ ...live, createdAtMs }], [], [saved], []);
  expect(rows(4)[0].update).toBeUndefined();
  expect(rows(5)[0].update?.createdAtMs).toBe(5);
});
