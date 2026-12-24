import { beforeEach, it, expect, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  request: vi.fn(),
  post: vi.fn(),
  native: vi.fn(),
}));
vi.mock("@capacitor/core", () => ({
  Capacitor: { getPlatform: () => "ios" },
  registerPlugin: () => ({ read: mocks.native }),
}));
vi.mock("./ankiImportRequest", () => ({
  requestAnkiCollection: mocks.request,
}));
vi.mock("../../../packages/ui/src/lib/instances", () => ({
  api: { token: "fixture-account", postJson: mocks.post },
}));
import { nativeAnkiEvidence } from "./nativeAnkiEvidence";
beforeEach(() => {
  vi.resetAllMocks();
});
it(
  "does not analyze or call Android when an iOS collection choice is " +
    "cancelled",
  async () => {
    mocks.request.mockRejectedValue(Error("cancelled"));
    await expect(nativeAnkiEvidence!.read("ja")).rejects.toThrow("cancelled");
    expect(mocks.native).not.toHaveBeenCalled();
    expect(mocks.post).not.toHaveBeenCalled();
  },
);
it(
  "preserves the export evidence date " +
    "when using a confirmed iOS collection",
  async () => {
    mocks.request.mockResolvedValue({
      observedAtMs: 1700000000000,
      notes: [
        {
          fields: { Front: "雨" },
          cards: [{ intervalDays: 21, reps: 3, queue: 2 }],
        },
      ],
    });
    mocks.post.mockResolvedValue({
      annotated: {
        lang: "ja",
        lines: [{ index: 0, tokens: [{ text: "雨", lemma: "雨" }] }],
      },
    });
    const snapshot = await nativeAnkiEvidence!.read("ja");
    expect(snapshot.observedAtMs).toBe(1700000000000);
    expect(snapshot.entries[0]).toMatchObject({
      reviewed: true,
      intervalDays: 21,
    });
    expect(mocks.native).not.toHaveBeenCalled();
  },
);
