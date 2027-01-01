import { beforeEach, expect, it, vi } from "vitest";
import { readingAccountScope } from "./readingRepository";
import { resolveAudioUrl, resolveSidecar } from "./audioSource";
import { version, type Copy, type SavedMix } from "./offlineMix";
import { packMix, unpackMix } from "./offlineMixTransfer";
import type { Sidecar } from "./types";
import type { LibraryEpisode } from "./driveLibrary";

vi.mock("./readingRepository", () => ({ readingAccountScope: vi.fn() }));
vi.mock("./audioSource", async (original) => ({
  ...(await original<typeof import("./audioSource")>()),
  resolveSidecar: vi.fn(),
  resolveAudioUrl: vi.fn(),
}));

const owner = "synthetic";
let bytes = "synthetic recording";
const revoke = vi.fn();
beforeEach(() => {
  vi.clearAllMocks();
  bytes = "synthetic recording";
  vi.mocked(readingAccountScope).mockReturnValue(owner);
  vi.mocked(resolveAudioUrl).mockImplementation(async () => {
    const url = URL.createObjectURL(new Blob([bytes]));
    return {
      url,
      revoke() {
        revoke();
        URL.revokeObjectURL(url);
      },
    };
  });
});

async function fixture(count = 2) {
  const sidecar = {
    lang: "ja",
    lines: Array.from({ length: count }, (_, i) => ({
      text: "灯台の光",
      index: i,
      startMs: i * 2000,
      endMs: i * 2000 + 1000,
      sourceStartMs: i * 2000 + 35000,
    })),
  } as Sidecar;
  vi.mocked(resolveSidecar).mockResolvedValue(sidecar);
  const source = async (phone: boolean): Promise<Copy> => {
    const ep = {
      id: phone ? "phone-id" : "desktop-id",
      captureId: "private-capture",
      source: phone ? "drive" : "daemon",
      playback: "saved",
      title: "Private show",
      lang: "ja",
      createdAtMs: phone ? 99 : 12,
    } as LibraryEpisode;
    return { ep, sidecar, source: await version(ep, sidecar) };
  };
  const controller = new AbortController();
  const shared = { lang: "ja", owner, signal: controller.signal };
  const desktop = { ...shared, ready: [await source(false)] };
  const phone = { ...shared, ready: [await source(true)] };
  const value: SavedMix = {
    mix: {
      clips: sidecar.lines.map((line, i) => ({
        source: desktop.ready[0].source,
        start: line.startMs,
        end: line.endMs,
        saved: i % 2 === 0,
      })),
      total: count * 1000,
      saved: (count / 2) * 1000,
      missing: 3,
      request: { minutes: "10", share: "0.5" },
    },
    position: { index: count - 1, offset: 170 },
  };
  return { desktop, phone, value, controller };
}

it.each([2, 500])("moves %i clips and the exact cursor", async (count) => {
  const { desktop, phone, value } = await fixture(count);
  const row = await packMix(value, desktop);
  expect(JSON.stringify(row).length).toBeLessThanOrEqual(16384);
  expect(row).not.toMatch(/灯台|private|recording|desktop|blob:/i);
  expect(row).not.toContain(desktop.ready[0].source);
  const next = await unpackMix(row, phone);
  expect(next.position).toEqual(value.position);
  expect(next.mix).toEqual({
    ...value.mix,
    clips: value.mix.clips.map((c) => ({
      ...c,
      source: phone.ready[0].source,
    })),
  });
  expect(revoke).toHaveBeenCalledTimes(2);
  expect(phone.ready[0].source).not.toBe(desktop.ready[0].source);
});

it("keeps listening results out of transferred cuts", async () => {
  const { desktop, phone, value } = await fixture();
  value.mix.request!.focus = "difficult";
  const row = await packMix(value, desktop);
  expect(row).not.toMatch(/focus|difficult/);
  const next = await unpackMix(row, phone);
  expect(next.mix.request).toEqual({ minutes: "10", share: "0.5" });
  expect(next.mix.clips).toHaveLength(value.mix.clips.length);
  expect(next.position).toEqual(value.position);
});

it("requires unambiguous authorized copies and identical bytes", async () => {
  const { desktop, phone, value } = await fixture();
  const row = await packMix(value, desktop);
  const [copy] = phone.ready;
  for (const ready of [[], [copy, copy]]) {
    await expect(unpackMix(row, { ...phone, ready })).rejects.toThrow();
  }
  bytes = "replacement audio";
  await expect(unpackMix(row, phone)).rejects.toThrow();
  expect(revoke).toHaveBeenCalledTimes(2);
  copy.ep.playback = "original";
  await expect(unpackMix(row, phone)).rejects.toThrow();
  expect(resolveAudioUrl).toHaveBeenCalledTimes(2);
});

it("rejects ambiguous recordings with different local IDs", async () => {
  const { desktop, phone, value } = await fixture();
  desktop.ready.push(phone.ready[0]);
  await expect(packMix(value, desktop)).rejects.toThrow();
  expect(resolveAudioUrl).not.toHaveBeenCalled();
});

it("cannot send partial, overlapping or non-dialogue ranges", async () => {
  const { desktop, value } = await fixture();
  for (const end of [800, 3000]) {
    value.mix.clips[0].end = end;
    await expect(packMix(value, desktop)).rejects.toThrow();
  }
  value.mix.clips[0] = value.mix.clips[1];
  await expect(packMix(value, desktop)).rejects.toThrow();
  expect(resolveAudioUrl).not.toHaveBeenCalled();
});

it("rejects damaged, stale and cancelled transfers", async () => {
  const { desktop, phone, value, controller } = await fixture();
  const row = await packMix(value, desktop);
  const changed = JSON.parse(row);
  changed[7]++;
  for (const raw of [JSON.stringify(changed), row.slice(1), "[]", null]) {
    await expect(unpackMix(raw, phone)).rejects.toThrow();
  }
  vi.mocked(resolveSidecar).mockResolvedValueOnce({
    ...phone.ready[0].sidecar,
    lines: [],
  });
  await expect(unpackMix(row, phone)).rejects.toThrow();
  vi.mocked(readingAccountScope).mockReturnValueOnce("someone else");
  await expect(unpackMix(row, phone)).rejects.toThrow();
  controller.abort();
  await expect(unpackMix(row, phone)).rejects.toThrow();
});

it("never fetches a network URL for audio", async () => {
  const { desktop, value } = await fixture();
  vi.mocked(resolveAudioUrl).mockResolvedValueOnce({
    url: "https://invalid.example/audio",
    revoke,
  });
  await expect(packMix(value, desktop)).rejects.toThrow();
  expect(revoke).toHaveBeenCalledOnce();
});
