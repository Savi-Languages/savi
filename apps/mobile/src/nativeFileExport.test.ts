import { beforeEach, expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({
  platform: "android",
  native: vi.fn(),
  share: vi.fn(),
  remove: vi.fn(),
}));
vi.mock("@capacitor/core", () => ({
  Capacitor: { getPlatform: () => m.platform },
  registerPlugin: () => ({ shareFile: m.native }),
}));
vi.mock("@capacitor/share", () => ({
  Share: { canShare: async () => ({ value: true }), share: m.share },
}));
vi.mock("@capacitor/filesystem", () => ({
  Directory: { Cache: "CACHE" },
  Filesystem: {
    readdir: async () => ({ files: [] }),
    writeFile: async () => {},
    getUri: async () => ({ uri: "file:///cache/exports/test/Savi-card.apkg" }),
    rmdir: m.remove,
  },
}));
import { nativeFileExport } from "./nativeFileExport";
beforeEach(() => {
  vi.clearAllMocks();
  m.platform = "android";
});
it(
  "passes the supplied Anki MIME type to Android instead of guessing from " +
    "its extension",
  async () => {
    await nativeFileExport({
      filename: "Savi-card.apkg",
      mime: "application/apkg",
      blob: new Blob(["deck"]),
    });
    expect(m.native).toHaveBeenCalledWith({
      url: "file:///cache/exports/test/Savi-card.apkg",
      mime: "application/apkg",
      title: "Savi-card.apkg",
    });
    expect(m.share).not.toHaveBeenCalled();
  },
);
it("keeps the iOS system file share path", async () => {
  m.platform = "ios";
  await nativeFileExport({
    filename: "Savi-card.apkg",
    mime: "application/apkg",
    blob: new Blob(["deck"]),
  });
  expect(m.share).toHaveBeenCalled();
  expect(m.native).not.toHaveBeenCalled();
});
