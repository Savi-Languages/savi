// @vitest-environment jsdom
import { mock } from "./nativeAudio.testFixtures";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { nativeAudio } from "./nativeAudio";
import { configurePlaybackElement } from "@ui/lib/playbackElement";
import OfflineMix from "@ui/views/OfflineMix";
import { mixStorage, plan } from "@ui/lib/offlineMix";
import { queue } from "@ui/lib/instances";
import type { EngagementSessionPayload } from "@ui/lib/types";

vi.mock("@ui/lib/offlineMix", async (original) => ({
  ...(await original<typeof import("@ui/lib/offlineMix")>()),
  checkMix: vi.fn(),
  copies: async () => ({
    ready: [{ source: "demo", ep: { title: "Synthetic" } }],
    failed: 0,
  }),
  openMixSource: async () => ({ url: "file:///synthetic.m4a" }),
  verifyMixSource: async () => ({ lang: "ja", lines: [] }),
}));
vi.mock("@ui/lib/watchReview", () => ({ watchReviewRequest: vi.fn() }));

it("loads, resumes and advances a mix through the native adapter", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  let elapsed = 0;
  vi.spyOn(performance, "now").mockImplementation(() => elapsed);
  vi.spyOn(queue, "currentOwner").mockReturnValue("qa");
  vi.spyOn(queue, "currentScope").mockReturnValue('["local","qa"]');
  const enqueue = vi
    .spyOn(queue, "enqueue")
    .mockResolvedValue({} as Awaited<ReturnType<typeof queue.enqueue>>);
  const key = mixStorage("fixture", "ja");
  const clip = { source: "demo", start: 1000, end: 3000, saved: false };
  const mix = plan([clip, { ...clip, start: 5500, end: 9000 }], 60000, 0);
  localStorage.setItem(
    key,
    JSON.stringify({ mix, position: { index: 0, offset: 500 } }),
  );
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  configurePlaybackElement(nativeAudio);
  const button = (name: string) =>
    [...host.querySelectorAll("button")].find((b) => b.textContent === name);
  let mixSeek = 0;
  const state = async (
    id: string,
    position: number,
    playing = false,
    ended = false,
  ) => {
    await act(async () => {
      mock.callback!({
        id,
        position,
        playing,
        ended,
        duration: 12,
        ready: true,
        mixSeek,
      });
    });
  };
  try {
    await act(async () => {
      root.render(
        <OfflineMix owner="fixture" lang="ja" episodes={[]} close={vi.fn()} />,
      );
    });
    await vi.waitFor(() => expect(mock.load).toHaveBeenCalledOnce());
    const first = mock.load.mock.calls[0][0];
    expect(first).toMatchObject({ startMs: 1500, endMs: 3000 });
    expect(first.episodeId).toBeUndefined();
    expect(mock.play).not.toHaveBeenCalled();
    await state(first.id, 1.5);
    expect(button("Play mix")?.disabled).toBe(false);
    await act(async () => button("Play mix")!.click());
    expect(mock.play).toHaveBeenCalledWith({ id: first.id });
    elapsed += 500;
    await state(first.id, 2, true);
    // Lock-screen pause and resume arrive as native snapshots. Do not
    // send another play request for the clip that is already playing.
    elapsed += 100;
    await state(first.id, 2.1);
    expect(button("Play mix")).toBeTruthy();
    expect(JSON.parse(localStorage.getItem(key)!).position.offset).toBe(1100);
    // A paused scrub from the phone has no local slider event.
    mixSeek++;
    await state(first.id, 1.25);
    expect(JSON.parse(localStorage.getItem(key)!).position.offset).toBe(250);
    expect(button("Play mix")).toBeTruthy();
    // A queued pre-seek snapshot cannot move the cursor backwards.
    mixSeek--;
    await state(first.id, 2.1, true);
    expect(JSON.parse(localStorage.getItem(key)!).position.offset).toBe(250);
    expect(button("Play mix")).toBeTruthy();
    mixSeek++;
    mixSeek++;
    await state(first.id, 2.1);
    elapsed += 8000;
    await state(first.id, 2.2, true);
    expect(button("Pause mix")).toBeTruthy();
    // Time spent seeking while hidden cannot count as listening.
    elapsed += 4000;
    mixSeek++;
    await state(first.id, 2.8, true);
    mixSeek++;
    await state(first.id, 2.2, true);
    elapsed += 400;
    await state(first.id, 2.6, true);
    expect(JSON.parse(localStorage.getItem(key)!).position.offset).toBe(1600);
    expect(mock.play).toHaveBeenCalledTimes(1);
    elapsed += 400;
    await state(first.id, 3, false, true);
    await vi.waitFor(() => expect(mock.load).toHaveBeenCalledTimes(2));
    const second = mock.load.mock.calls[1][0];
    expect(second).toMatchObject({ startMs: 5500, endMs: 9000 });
    expect(first.mixStartMs).toBe(1000);
    expect(second.mixStartMs).toBe(5500);
    expect(second.id).not.toBe(first.id);
    mixSeek = 0;
    await state(first.id, 3, false, true);
    expect(mock.play).toHaveBeenCalledTimes(1);
    mixSeek = 1;
    await state(second.id, 5.5);
    expect(mock.play).toHaveBeenLastCalledWith({ id: second.id });
    elapsed += 500;
    await state(second.id, 6, true);
    await act(async () => button("Pause mix")!.click());
    expect(button("Play mix")).toBeTruthy();
    // A snapshot queued before the pause must not restart the mix.
    // A pause from before the latest scrub is not its acknowledgement.
    mixSeek = 0;
    await state(second.id, 5.5);
    mixSeek = 1;
    elapsed += 1000;
    await state(second.id, 6.5, true);
    expect(button("Play mix")).toBeTruthy();
    await state(second.id, 9, false, true);
    expect(host.textContent).not.toContain("Mix complete");
    expect(JSON.parse(localStorage.getItem(key)!).position.offset).toBe(500);
    await act(async () => button("Play mix")!.click());
    expect(mock.seek).toHaveBeenLastCalledWith({ id: second.id, position: 6 });
    expect(mock.play).toHaveBeenCalledTimes(3);
    await state(second.id, 6, true);
    await act(async () => button("Pause mix")!.click());
    // Once the service reports the pause, accept lock-screen Play again.
    await state(second.id, 6);
    await state(second.id, 6.4, true);
    expect(button("Pause mix")).toBeTruthy();
    elapsed += 2600;
    await state(second.id, 9, false, true);
    expect(host.textContent).toContain("Mix complete");
    expect(JSON.parse(localStorage.getItem(key)!).position).toEqual({
      index: 0,
      offset: 0,
    });
    expect(mock.play).toHaveBeenCalledTimes(3);
    const heard = enqueue.mock.calls.map(
      ([, row]) => (row as EngagementSessionPayload).engagedMs,
    );
    expect(heard).toEqual([600, 800, 500, 2600]);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    localStorage.removeItem(key);
    configurePlaybackElement(null);
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});
