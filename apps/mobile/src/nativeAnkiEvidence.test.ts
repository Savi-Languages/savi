import { beforeEach, it, expect, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  read: vi.fn(),
  post: vi.fn(),
  token: "account-a",
}));
vi.mock("@capacitor/core", () => ({
  Capacitor: { getPlatform: () => "android" },
  registerPlugin: () => ({ read: mocks.read }),
}));
vi.mock("../../../packages/ui/src/lib/instances", () => ({
  api: {
    get token() {
      return mocks.token;
    },
    postJson: mocks.post,
  },
}));
import { nativeAnkiEvidence } from "./nativeAnkiEvidence";
const source = {
  observedAtMs: 1000,
  notes: [
    {
      fields: { Front: "雨", Back: "private answer" },
      cards: [{ intervalDays: 0, reps: 0, queue: 0 }],
    },
  ],
};
beforeEach(() => {
  vi.resetAllMocks();
  mocks.token = "account-a";
  mocks.read.mockResolvedValue(source);
  mocks.post.mockResolvedValue({
    annotated: {
      lang: "ja",
      lines: [{ index: 0, tokens: [{ text: "雨", lemma: "雨" }] }],
    },
  });
});
it(
  "sends cleaned candidate text, " + "never raw answer fields or media",
  async () => {
    const result = await nativeAnkiEvidence!.read("ja");
    expect(mocks.post).toHaveBeenCalledWith("/v2/study/episode", {
      episodeId: "anki-evidence",
      lang: "ja",
      lines: [{ index: 0, text: "雨" }],
    });
    expect(result.entries[0]).toMatchObject({
      text: "雨",
      reviewed: false,
      intervalDays: 0,
    });
  },
);
it(
  "does not analyze a collection if the account changed during native " +
    "access",
  async () => {
    mocks.read.mockImplementation(async () => {
      mocks.token = "account-b";
      return source;
    });
    await expect(nativeAnkiEvidence!.read("ja")).rejects.toThrow(
      "Account changed",
    );
    expect(mocks.post).not.toHaveBeenCalled();
  },
);
it("rejects analysis completion after an account switch", async () => {
  mocks.post.mockImplementation(async () => {
    mocks.token = "account-b";
    return { annotated: { lang: "ja", lines: [] } };
  });
  await expect(nativeAnkiEvidence!.read("ja")).rejects.toThrow(
    "Account changed",
  );
});
