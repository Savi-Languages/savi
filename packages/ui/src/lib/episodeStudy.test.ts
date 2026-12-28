import { expect, it, vi } from "vitest";
import { api } from "./instances";
import { ApiError } from "./api";
import type { LibraryEpisode } from "./driveLibrary";
import { flaggedActions, studyEpisode } from "./episodeStudy";
import { recapPlan } from "./recapPlan";
import type { Sidecar, SynthesisReport } from "./types";
it(
  "uses server analyzer identities and immutable retry-safe flag IDs, not " +
    "compound display words",
  () => {
    const lemmas = ["秩序", "守る", "秩序"];
    const actions = flaggedActions("ja", "ep", 7, lemmas, 1234);
    expect(actions.map((a) => a.lemma)).toEqual(["秩序", "守る"]);
    expect(
      actions.every((a) => a.kind === "flagged" && a.occurredAtMs === 1234),
    ).toBe(true);
    expect(new Set(actions.map((a) => a.id)).size).toBe(2);
    expect(actions[0].source).toBe("episode:ep:line:7");
  },
);
it(
  "builds the desktop recap order and exact silence timing from source " +
    "line indexes",
  () => {
    const report = {
      wordBox: [
        { lemma: "A", lineIndexes: [7] },
        { lemma: "B", lineIndexes: [42] },
      ],
      new: [],
    } as unknown as SynthesisReport;
    const sidecar = {
      lines: [
        { index: 7, startMs: 1000, endMs: 3000 },
        { index: 42, startMs: 9000, endMs: 10000 },
      ],
    } as Sidecar;
    const plan = recapPlan(
      report,
      {
        new: [],
        wordBox: [{ lemma: "B", graduationCandidate: true } as never],
      },
      sidecar,
    );
    expect(plan.words).toEqual(["B", "A"]);
    expect(plan.segments).toEqual([
      { startMs: 9000, endMs: 10000 },
      { silenceMs: 400 },
      { startMs: 9000, endMs: 10000 },
      { silenceMs: 900 },
      { startMs: 1000, endMs: 3000 },
      { silenceMs: 400 },
      { startMs: 1000, endMs: 3000 },
    ]);
  },
);
it("does not silently invent audio for missing recap lines", () => {
  expect(() =>
    recapPlan(
      {
        new: [{ lemma: "missing", lineIndexes: [5] }],
        wordBox: [],
      } as unknown as SynthesisReport,
      { new: [], wordBox: [] },
      { lines: [] } as unknown as Sidecar,
    ),
  ).toThrow("No words");
});

it("probes a missing analysis route again after two minutes", async () => {
  let now = 150000;
  const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
  const error = new ApiError(404, "Missing", "/v2/study/episode");
  const request = vi.spyOn(api, "postJson").mockRejectedValue(error);
  const sidecar = { lang: "ja", lines: [] } as unknown as Sidecar;
  const episode = { source: "drive", id: "one", lang: "ja" } as LibraryEpisode;
  try {
    await expect(studyEpisode(episode, sidecar)).rejects.toBe(error);
    await expect(studyEpisode({ ...episode, id: "two" }, sidecar)).rejects.toBe(
      error,
    );
    expect(request).toHaveBeenCalledOnce();
    now += 120001;
    request.mockResolvedValue({ annotated: { lines: [] }, synthesis: {} });
    expect(await studyEpisode(episode, sidecar)).toHaveProperty("synthesis");
    expect(request).toHaveBeenCalledTimes(2);
  } finally {
    clock.mockRestore();
    request.mockRestore();
  }
});
