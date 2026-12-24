import { afterEach, expect, it, vi } from "vitest";
import { configureAnkiFileExport } from "./ankiFileExport";
import { exportReadingAnki } from "./readingAnkiExport";
import { ReadingRepository, readingAccountScope } from "./readingRepository";
import { readingReviewItem } from "./readingStudy";
import { readingSample } from "./readingSample";
import { ReadingAnkiQueue } from "./readingLocalTools";
vi.mock("./instances", () => ({
  api: {
    token: "header." + btoa(JSON.stringify({ sub: "qa-only" })) + ".signature",
  },
  daemonApi: { hasBaseUrl: false },
}));
const item = readingReviewItem(readingSample(), 0, { text: "雨", lemma: "雨" });
afterEach(() => {
  configureAnkiFileExport(null);
  vi.restoreAllMocks();
});
it(
  "exports dictionary meaning, sentence and optional audio without writing " +
    "the desktop queue or claiming an import",
  async () => {
    const host = vi.fn().mockResolvedValue(undefined),
      put = vi.fn();
    configureAnkiFileExport(host);
    const repository = new ReadingRepository(readingAccountScope(), {
      get: async () => undefined,
      put,
      all: async () => [],
    });
    const message = await exportReadingAnki({
      repository,
      item,
      deck: "Savi",
      cardType: "word",
      reading: "あめ",
      audioBase64: "wav",
      sourceTitle: "Rain",
      dictionary: { entries: [{ senses: [{ glosses: ["rain"] }] }] } as never,
    });
    expect(host).toHaveBeenCalledWith(
      expect.objectContaining({
        front: "雨",
        back: expect.stringContaining("rain"),
        reading: "あめ",
        audioBase64: "wav",
      }),
    );
    expect(message).toContain("deck prepared");
    expect(message).not.toContain("note ");
    expect(put).not.toHaveBeenCalled();
  },
);
it("does not export a blank answer when dictionary lookup failed", async () => {
  const host = vi.fn();
  configureAnkiFileExport(host);
  await expect(
    exportReadingAnki({
      repository: { scope: readingAccountScope() } as never,
      item,
      deck: "Savi",
      cardType: "sentence",
      sourceTitle: "Rain",
      dictionary: null,
    }),
  ).rejects.toThrow("dictionary definition");
  expect(host).not.toHaveBeenCalled();
});
it("rejects a stale account before exporting its card", async () => {
  const host = vi.fn();
  configureAnkiFileExport(host);
  await expect(
    exportReadingAnki({
      repository: { scope: "old-account" } as never,
      item,
      deck: "Savi",
      cardType: "word",
      sourceTitle: "Rain",
      dictionary: null,
    }),
  ).rejects.toThrow("Account changed");
  expect(host).not.toHaveBeenCalled();
});
it("preserves desktop queue delivery and confirmed note IDs", async () => {
  const prepare = vi
    .spyOn(ReadingAnkiQueue.prototype, "prepare")
    .mockResolvedValue({ key: "pending" } as never);
  const send = vi
    .spyOn(ReadingAnkiQueue.prototype, "send")
    .mockResolvedValue({ noteId: 1234 });
  const message = await exportReadingAnki({
    repository: { scope: readingAccountScope() } as never,
    item,
    deck: "Desktop",
    cardType: "sentence",
    sourceTitle: "Rain",
    dictionary: null,
  });
  expect(prepare).toHaveBeenCalled();
  expect(send).toHaveBeenCalledWith({ key: "pending" });
  expect(message).toBe("Exported to Anki · note 1234");
});
