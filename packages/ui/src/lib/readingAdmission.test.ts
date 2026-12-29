import { beforeEach, expect, it, vi } from "vitest";
import {
  readingReviewItem,
  saveReadingTarget,
  markReadingKnown,
} from "./readingStudy";
import type { ReadingDocument } from "./reading";
const mock = vi.hoisted(() => ({
  request: vi.fn(),
  api: { token: "dev:reading", baseUrl: "local" },
}));
vi.mock("./instances", () => ({ api: mock.api }));
vi.mock("./watchReview", async (original) => ({
  ...(await original<typeof import("./watchReview")>()),
  watchReviewRequest: mock.request,
}));
const doc = {
  id: "test",
  lang: "ja",
  title: "Book",
  sentences: [{ text: "夕暮れ" }, { text: "夕暮れ" }],
} as ReadingDocument;
const target = readingReviewItem(doc, 0, { text: "夕暮れ" });
beforeEach(() => {
  mock.api.token = "dev:" + crypto.randomUUID();
  mock.request.mockReset().mockImplementation(async (path, method, body) => {
    if (method === "POST") return { ...body, id: "id-" + body.episodeId };
    return {
      ...target,
      id: path.slice(1),
      state: body.rating === "admit" ? "scheduled" : "bookmark",
      feedback: body.rating === "already_known" ? "already_known" : null,
    };
  });
});
it("keeps distinct passages separate", async () => {
  await saveReadingTarget(target, false);
  await saveReadingTarget(readingReviewItem(doc, 1, { text: "夕暮れ" }), false);
  expect(mock.request).toHaveBeenCalledTimes(2);
});
it(
  "collapses simultaneous and repeated " +
    "saves, then promotes the bookmark once",
  async () => {
    await Promise.all([
      saveReadingTarget(target, false),
      saveReadingTarget(target, false),
    ]);
    await saveReadingTarget(target, false);
    await saveReadingTarget(target, true);
    await saveReadingTarget(target, true);
    expect(mock.request.mock.calls.map((c) => c[1])).toEqual(["POST", "PUT"]);
  },
);
it(
  "skips repeat known writes but " +
    "never leaks an answer to the next account",
  async () => {
    await markReadingKnown(target);
    await markReadingKnown(target);
    mock.api.token = "dev:" + crypto.randomUUID();
    await markReadingKnown(target);
    expect(mock.request.mock.calls.map((c) => c[1])).toEqual([
      "POST",
      "PUT",
      "POST",
      "PUT",
    ]);
  },
);

it(
  "keeps listening practice separate " +
    "from the original scheduled word after reload",
  async () => {
    const { studyProgress } = await import("./studyProgress");
    const progress = studyProgress();
    const word = { ...target, id: "source", state: "scheduled" };
    const audio = {
      ...target,
      id: "source:listening",
      learningKind: "listening",
      state: "candidate",
    };
    mock.request
      .mockResolvedValueOnce({ items: [word, audio] })
      .mockResolvedValueOnce({ items: [word] });
    await progress.refresh(true);
    expect(progress.status(target)).toMatchObject({
      saved: true,
      learning: true,
      listening: true,
    });
    expect((await progress.write(target, "listening")).id).toBe(audio.id);
    expect((await saveReadingTarget(target, true)).id).toBe(word.id);
    expect(
      mock.request.mock.calls.map(([path, method]) => [path, method]),
    ).toEqual([
      ["", "GET"],
      ["?saved=true", "GET"],
    ]);
  },
);

it(
  "shares a review target between contexts " +
    "without hiding other senses or saves",
  async () => {
    const { studyProgress } = await import("./studyProgress");
    const other = readingReviewItem(doc, 1, { text: "夕暮れ" });
    await Promise.all([
      saveReadingTarget(target, true),
      saveReadingTarget(other, true),
    ]);
    expect(mock.request).toHaveBeenCalledTimes(2);
    expect(studyProgress().status(other)).toMatchObject({
      learning: true,
      saved: false,
    });
    expect(
      studyProgress().status({ ...other, meaning: "different" }).learning,
    ).toBe(false);
    await saveReadingTarget(other, false);
    expect(mock.request).toHaveBeenCalledTimes(3);
  },
);
it(
  "does not undo successful " + "writes when an older list arrives late",
  async () => {
    const { studyProgress } = await import("./studyProgress");
    const history = studyProgress();
    let release!: (value: unknown) => void;
    mock.request.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    const refresh = history.refresh(true);
    expect(history.checking).toBe(true);
    await saveReadingTarget(target, false);
    await saveReadingTarget(target, true);
    release({ items: [] });
    await refresh;
    expect(history.checking).toBe(false);
    expect(history.status(target)).toMatchObject({
      saved: true,
      learning: true,
    });
  },
);
it(
  "never promotes a pending " + "save after the active account changes",
  async () => {
    mock.request.mockImplementationOnce(async () => {
      mock.api.token = "dev:another";
      return { ...target, id: "saved" };
    });
    await expect(saveReadingTarget(target, true)).rejects.toThrow(
      "Account changed",
    );
    expect(mock.request).toHaveBeenCalledTimes(1);
  },
);

it(
  "resumes from confirmed episode records without " +
    "reviving dismissed cards or losing a partial save",
  async () => {
    const { episodeProgress } = await import("./episodeProgress");
    const { generatedReason } = await import("./studyProgress");
    const lines = ["学校", "電話", "旅行", "食事"].map((text, index) => ({
      text,
      index,
      startMs: index * 1000,
      endMs: index * 1000 + 900,
      sourceStartMs: index * 1000,
    }));
    const generated = { ...target, episodeId: "show", reason: generatedReason };
    const rows = [
      { ...generated, focus: "学校", lineStartMs: 0, admittedAtMs: 1 },
      { ...generated, focus: "電話", lineStartMs: 1000, dismissed: true },
      { ...generated, focus: "旅行", lineStartMs: 2000 },
      {
        ...generated,
        focus: "食事",
        lineStartMs: 3000,
        lang: "zh",
        admittedAtMs: 2,
      },
      {
        ...target,
        episodeId: "other",
        focus: "仕事",
        meaning: "work",
        state: "scheduled" as const,
      },
    ];
    const progress = episodeProgress(rows, "show", "ja", lines);
    expect(progress.startIndex).toBe(1);
    expect(progress.exclude).toEqual(new Set(["学校", "電話", "仕事"]));
  },
);
