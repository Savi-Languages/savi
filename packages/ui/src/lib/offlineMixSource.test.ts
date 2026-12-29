import { beforeEach, expect, it, vi } from "vitest";
import { copies, openMixSource, version } from "./offlineMix";
import { readingAccountScope } from "./readingRepository";
import { resolveAudioUrl, resolveSidecar } from "./audioSource";
import type { LibraryEpisode } from "./driveLibrary";
import type { Sidecar } from "./types";

vi.mock("./audioSource", () => ({
  resolveAudioUrl: vi.fn(),
  resolveSidecar: vi.fn(),
}));
vi.mock("./readingRepository", () => ({ readingAccountScope: vi.fn() }));

const ep = {
  id: "ep",
  source: "daemon",
  lang: "es",
  playback: "saved",
} as LibraryEpisode;
const sidecar = { lang: "ja", lines: [], spans: [] } as unknown as Sidecar;
const owner = "synthetic";
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(readingAccountScope).mockReturnValue(owner);
  vi.mocked(resolveSidecar).mockResolvedValue(sidecar);
});

it.each([
  ["es", "ja", "ja", true],
  ["es", "ja", "es", false],
  ["und", "ja-JP", "ja", true],
  ["es", "und", "es", true],
  ["ja", "ja", "ja", true],
])(
  "filters %s recordings with %s captions for %s",
  async (lang, track, study, allowed) => {
    vi.mocked(resolveSidecar).mockResolvedValue({ ...sidecar, lang: track });
    const result = await copies([{ ...ep, lang }], owner, study);
    expect(result.ready).toHaveLength(allowed ? 1 : 0);
    expect(result.failed).toBe(0);
  },
);

it("never streams originals or unavailable downloads", async () => {
  vi.mocked(resolveSidecar).mockRejectedValue(new Error("Missing"));
  const result = await copies(
    [ep, { ...ep, playback: "original" }],
    owner,
    "ja",
  );
  expect(result).toEqual({ ready: [], failed: 2 });
  expect(resolveSidecar).toHaveBeenCalledOnce();
  expect(resolveAudioUrl).not.toHaveBeenCalled();
});

it("refuses replaced transcripts before opening audio", async () => {
  const copy = { ep, sidecar, source: await version(ep, sidecar) };
  vi.mocked(resolveSidecar).mockResolvedValue({ ...sidecar, lang: "fr" });
  await expect(
    openMixSource(copy, owner, new AbortController().signal),
  ).rejects.toThrow(/changed/);
  expect(resolveAudioUrl).not.toHaveBeenCalled();
});

it.each(["cancel", "switch account"])(
  "releases late audio on %s",
  async (reason) => {
    const copy = { ep, sidecar, source: await version(ep, sidecar) };
    const controller = new AbortController();
    const revoke = vi.fn();
    vi.mocked(resolveAudioUrl).mockImplementation(async () => {
      if (reason === "cancel") controller.abort();
      else vi.mocked(readingAccountScope).mockReturnValue("someone else");
      return { url: "blob:synthetic", revoke };
    });
    await expect(openMixSource(copy, owner, controller.signal)).rejects.toThrow(
      /Cancelled|Account changed/,
    );
    expect(revoke).toHaveBeenCalledOnce();
  },
);
