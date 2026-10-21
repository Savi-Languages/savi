import { beforeEach, expect, it, vi } from "vitest";
import { SidecarCache } from "./encounterLine";
import { resolveTodayOrigin } from "./todayOrigin";
import type { LibraryEpisode } from "./driveLibrary";
import type { TodayPrompt } from "./todayReview";
const sidecar = vi.hoisted(() => vi.fn());
vi.mock("./audioSource", () => ({ resolveSidecar: sidecar }));
const episode = { id: "Show/S01E02", captureId: "netflix_42", show: "Origin show", title: "Episode 2", source: "daemon" } as LibraryEpisode;
const contexts = [{ surface: "任命", source: "ambient:Browser", atMs: 3 },
  { surface: "任命", source: "watch:netflix:42:4000", atMs: 2 }];
const prompt = { owner: "word", context: contexts[0], card: { contexts }, originContexts: contexts } as Extract<TodayPrompt, { owner: "word" }>;
beforeEach(() => sidecar.mockReset().mockResolvedValue({ lines: [{ index: 7, sourceStartMs: 4000, startMs: 1000, endMs: 2500, text: "彼を部長に任命した。" }] }));
it("uses a later recorded encounter for the show, full sentence and original clip together", async () => {
  const origin = await resolveTodayOrigin(prompt, new SidecarCache([episode]));
  expect(origin.label).toBe("Origin show · Episode 2");
  expect(origin.line).toMatchObject({ text: "彼を部長に任命した。", startMs: 1000, endMs: 2500, episode });
});
it("retains known show metadata when the recording cannot be loaded", async () => {
  sidecar.mockRejectedValueOnce(Error("offline"));
  const origin = await resolveTodayOrigin(prompt, new SidecarCache([episode]));
  expect(origin.label).toBe("Origin show · Episode 2");
  expect(origin.line).toBeNull();
});
it("does not invent a show or sentence for an ambient-only word", async () => {
  const origin = await resolveTodayOrigin({ ...prompt, originContexts: [contexts[0]] }, new SidecarCache([episode]));
  expect(origin.label).toBe("Origin not recorded");
  expect(origin.line).toBeNull();
  expect(sidecar).not.toHaveBeenCalled();
});
it("keeps the episode filter's encounter selection instead of borrowing a different show's sentence", async () => {
  const origin = await resolveTodayOrigin({ ...prompt, originContexts: [{ ...contexts[0], source: "episode:Missing:line:1" }] }, new SidecarCache([episode]));
  expect(origin.line).toBeNull();
  expect(origin.label).toBe("Missing");
});
it("resolves episode cards against the session sidecar once with condensed bounds", async () => {
  const cache = new SidecarCache([episode]);
  const card = { owner: "episode", item: { episodeId: "netflix:42", lineStartMs: 4000,
    show: "Origin show", episodeTitle: "Episode 2" } } as Extract<TodayPrompt, { owner: "episode" }>;
  const first = await resolveTodayOrigin(card, cache);
  expect(first.line).toMatchObject({ startMs: 1000, endMs: 2500, episode });
  expect((await resolveTodayOrigin({ ...card, item: { ...card.item, episodeId: episode.id } } as TodayPrompt, cache)).line).toEqual(first.line);
  expect(sidecar).toHaveBeenCalledTimes(1);
});
