import { expect, it } from "vitest";
import {
  plan,
  candidates,
  clampCursor,
  mixStorage,
  restoreMix,
  type Copy,
} from "./offlineMix";
import type { WatchReviewItem } from "./watchReview";

const a = { source: "a", start: 0, end: 2000, saved: true };
const line = {
  index: 0,
  text: "初めて",
  startMs: 0,
  endMs: 2000,
  sourceStartMs: 7500,
};
const copy = {
  ep: { captureId: "episode_1", id: "x" },
  source: "a",
  sidecar: { lines: [line] },
} as Copy;
const mark = {
  id: "1",
  episodeId: "episode:1",
  lineText: line.text,
  lineStartMs: 7500,
  lang: "ja",
} as WatchReviewItem;
it("merges overlap within one revision and allocates by time", () => {
  const mix = plan(
    [
      a,
      a,
      { ...a, start: 1000, end: 3000 },
      { ...a, source: "b", end: 3000, saved: false },
    ],
    6000,
    0.5,
  );
  expect(mix).toMatchObject({
    total: 6000,
    saved: 3000,
    clips: [{ end: 3000 }, { source: "b" }],
  });
});
it("never backfills missing saved time or truncates a cue", () => {
  expect(plan([{ ...a, saved: false }], 5000, 0.5).total).toBe(2000);
  expect(plan([a], 1500, 1).clips).toHaveLength(0);
});
it("fills ten minutes by time with no repeated cuts", () => {
  const rows = Array.from({ length: 120 }, (_, i) => ({
    source: "recording",
    start: i * 6000,
    end: i * 6000 + 5000,
    saved: i % 2 === 0,
  }));
  const mix = plan([...rows, ...rows], 600000, 0.5);
  expect(mix.total).toBe(600000);
  expect(mix.saved).toBe(300000);
  expect(mix.clips).toHaveLength(120);
  expect(new Set(mix.clips.map((c) => c.start)).size).toBe(120);
});

it("drops unusable target metadata without losing the old position", () => {
  const mix = plan([a], 60000, 1);
  const position = { index: 0, offset: 1310 };
  for (const request of [
    undefined,
    null,
    { minutes: "10", share: "2" },
    { minutes: "12", share: "1" },
    { minutes: "1", share: "0" },
  ]) {
    const raw = JSON.stringify({ mix: { ...mix, request }, position });
    expect(restoreMix(raw)).toEqual({ mix, position });
  }
});
it("matches original time and text, using condensed time to play", () => {
  const rows = candidates(
    [copy],
    [
      mark,
      { ...mark, id: "missing", lineStartMs: 0 },
      { ...mark, id: "changed", lineText: "other" },
      { ...mark, id: "untimed", textTiming: "untimed" },
      { ...mark, id: "other", lang: "es" },
    ],
    "ja",
  );
  expect(rows.all).toEqual([a]);
  expect(rows.missing).toBe(3);
  const duplicate = {
    ...copy,
    sidecar: { ...copy.sidecar, lines: [line, line] },
  };
  expect(candidates([duplicate], [mark], "ja").missing).toBe(1);
});
it("keeps ambiguous saves ambiguous after a material filter", () => {
  const other = { ...copy, source: "b" };
  const rows = candidates(
    [copy, other],
    [{ ...mark, episodeId: "x" }],
    "ja",
    (c) => c === copy,
  );
  expect(rows.all).toEqual([{ ...a, saved: false }]);
  expect(rows.missing).toBe(1);
  expect(plan(rows.all, 60000, 1).total).toBe(0);
});
it("ignores an unknown focus while retaining the cursor and duration", () => {
  const mix = plan([a], 60000, 1);
  const position = { index: 0, offset: 51 };
  const request = { minutes: "1", share: "1" };
  const raw = JSON.stringify({
    mix: { ...mix, request: { ...request, focus: "other" } },
    position,
  });
  expect(restoreMix(raw)).toEqual({ mix: { ...mix, request }, position });
});
it("does not duplicate one save across ambiguous downloads", () => {
  const other = { ...copy, source: "b" };
  for (const episodeId of ["x", "episode_1", "episode:1"]) {
    const result = candidates([copy, other], [{ ...mark, episodeId }], "ja");
    expect(result.missing).toBe(1);
    expect(result.all.some((c) => c.saved)).toBe(false);
  }
});
it("prefers an exact source and ignores explicitly removed bookmarks", () => {
  const direct = {
    ...copy,
    source: "b",
    ep: { ...copy.ep, id: mark.episodeId, captureId: "distinct" },
  };
  const result = candidates([copy, direct], [mark], "ja");
  expect(result.all.filter((c) => c.saved)).toEqual([{ ...a, source: "b" }]);
  const removed = candidates([copy], [{ ...mark, bookmarked: false }], "ja");
  expect(removed).toEqual({ all: [{ ...a, saved: false }], missing: 0 });
});
it("normalizes aliases only for capture IDs", () => {
  const other = {
    ...copy,
    source: "b",
    ep: {
      ...copy.ep,
      id: "episode_1",
      captureId: "other",
    },
  };
  const result = candidates([copy, other], [mark], "ja");
  expect(result.all.filter((c) => c.saved)).toEqual([a]);
});
it("rejects invalid manifests but clamps valid legacy progress", () => {
  const mix = plan([a], 3000, 1);
  const position = { index: 3, offset: 3000 };
  expect(restoreMix(JSON.stringify({ mix, position }))?.position).toEqual({
    index: 0,
    offset: 1999,
  });
  for (const value of [
    null,
    {},
    { ...mix, saved: 1 },
    { ...mix, total: 3 },
    { ...mix, missing: -1 },
    { ...mix, clips: Array(501).fill(a) },
    { ...mix, clips: [{ ...a, saved: "yes" }] },
    { ...mix, clips: [{ ...a, end: a.start }] },
    { ...mix, clips: [{ ...a, source: null }] },
  ])
    expect(
      restoreMix(JSON.stringify({ mix: value, position })),
    ).toBeUndefined();
  expect(restoreMix("{")).toBeUndefined();
});
it("clamps progress inside the mix and scopes stored positions", () => {
  const mix = plan([a], 2000, 1);
  expect(clampCursor(mix, { index: 99, offset: 4000 })).toEqual({
    index: 0,
    offset: 1999,
  });
  expect(mixStorage("a", "ja")).not.toBe(mixStorage("b", "ja"));
  expect(mixStorage("a", "ja")).not.toBe(mixStorage("a", "es"));
});

it("never promotes overlapping dialogue to Saved", () => {
  const overlap = { ...a, start: 1000, end: 10000, saved: false };
  const next = { ...overlap, start: 10000, end: 11000 };
  const rows = [overlap, next, a];
  expect(plan(rows, 12000, 1)).toMatchObject({
    clips: [a],
    saved: 2000,
    total: 2000,
  });
  expect(plan(rows, 24000, 0.5)).toMatchObject({
    clips: [a, next],
    saved: 2000,
    total: 3000,
  });
  expect(plan(rows, 12000, 0).clips).toEqual([next]);
});
