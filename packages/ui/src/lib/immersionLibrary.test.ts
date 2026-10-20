import { expect, it, vi } from "vitest";
const prepare = vi.hoisted(() => vi.fn());
vi.mock("./instances", () => ({ daemonApi: { hasBaseUrl: false }, drive: {} }));
vi.mock("./audioSyncSettings", () => ({ getAudioSync: () => ({ enabled: false }) }));
vi.mock("./reviewPreparation", () => ({ prepareLibraryVocabulary: prepare }));
import { immersionLibrary } from "./immersion";

it("lets Today read library metadata without preparing new reviews while preserving the old default", async () => {
  expect((await immersionLibrary({ prepareReview: false })).episodes).toEqual([]);
  expect(prepare).not.toHaveBeenCalled();
  await immersionLibrary();
  await vi.waitFor(() => expect(prepare).toHaveBeenCalledWith([]));
});
