import { beforeEach, expect, it, vi } from "vitest";
const mock = vi.hoisted(() => ({
  platform: "android",
  selectOwner: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@capacitor/core", () => ({
  Capacitor: { getPlatform: () => mock.platform },
  registerPlugin: () => ({ selectOwner: mock.selectOwner }),
}));
import { selectPlaybackAccount } from "./playbackAccount";
beforeEach(() => {
  mock.platform = "android";
  vi.clearAllMocks();
});
it("sets and clears Android's authorized resumption owner", async () => {
  await selectPlaybackAccount("a");
  await selectPlaybackAccount("");
  expect(mock.selectOwner.mock.calls).toEqual([
    [{ owner: "a" }],
    [{ owner: "" }],
  ]);
});
it("does not call the Android-only method on iOS", async () => {
  mock.platform = "ios";
  await selectPlaybackAccount("a");
  expect(mock.selectOwner).not.toHaveBeenCalled();
});
