import { describe, expect, it, vi } from "vitest";
import { bytesToBase64, restoreEpisodeFromDrive } from "./restoreFromDrive";
import type { DriveEpisode } from "./driveLibrary";

type RestoreBody = {
  sidecarJson: string;
  audioBase64: string;
  recapBase64?: string;
  subtitlesBase64?: string;
};
const restoreStub = () =>
  vi.fn(async (_id: string, _body: RestoreBody) => ({
    ok: true,
    episodeId: _id,
    restoredSubtitles: _body.subtitlesBase64 !== undefined,
  }));

function res(body: Uint8Array | string, ok = true, status = 200): Response {
  return {
    ok,
    status,
    arrayBuffer: async () =>
      (typeof body === "string" ? new TextEncoder().encode(body) : body).buffer,
    text: async () =>
      typeof body === "string" ? body : new TextDecoder().decode(body),
  } as unknown as Response;
}

const episode = (over: Partial<DriveEpisode> = {}): DriveEpisode => ({
  captureId: "netflix_81",
  episodeId: "Show/Ep1",
  lang: "ja",
  title: "Ep 1",
  lineCount: 5,
  durationMs: 1000,
  show: null,
  showId: null,
  audioFileId: "audio-1",
  sidecarFileId: "sidecar-1",
  subtitlesFileId: null,
  recapFileId: null,
  ...over,
});

describe("bytesToBase64", () => {
  it("round-trips (incl. a large buffer past the chunk size)", () => {
    const big = new Uint8Array(0x8000 * 2 + 5).map((_, i) => i % 256);
    const b64 = bytesToBase64(big);
    const back = new Uint8Array([...atob(b64)].map((c) => c.charCodeAt(0)));
    expect(back).toEqual(big);
  });
});

describe("restoreEpisodeFromDrive", () => {
  it(
    "downloads audio + sidecar (+ recap) " + "and posts them to the daemon",
    async () => {
      const drive = {
        getMedia: vi.fn(async (id: string) => {
          if (id === "audio-1") return res(new Uint8Array([1, 2, 3]));
          if (id === "sidecar-1") return res('{"title":"Ep 1"}');
          if (id === "recap-1") return res(new Uint8Array([9, 9]));
          throw new Error(`unexpected ${id}`);
        }),
      };
      const daemonApi = { restoreEpisode: restoreStub() };

      await restoreEpisodeFromDrive(
        drive,
        daemonApi,
        episode({ recapFileId: "recap-1" }),
      );

      expect(daemonApi.restoreEpisode).toHaveBeenCalledOnce();
      const [id, body] = daemonApi.restoreEpisode.mock.calls[0];
      expect(id).toBe("Show/Ep1");
      expect(body.sidecarJson).toBe('{"title":"Ep 1"}');
      expect(body.audioBase64).toBe(bytesToBase64(new Uint8Array([1, 2, 3])));
      expect(body.recapBase64).toBe(bytesToBase64(new Uint8Array([9, 9])));
    },
  );

  it("requires the daemon to confirm full subtitle restoration", async () => {
    const subtitles = "1\n00:00:00,000 --> 00:00:01,000\nUnseen dialogue\n";
    const drive = {
      getMedia: vi.fn(async (id: string) =>
        res(id === "srt" ? subtitles : "{}"),
      ),
    };
    const restoreEpisode = restoreStub();
    const input = episode({ subtitlesFileId: "srt" });
    await restoreEpisodeFromDrive(drive, { restoreEpisode }, input);
    expect(atob(restoreEpisode.mock.calls[0][1].subtitlesBase64!)).toBe(
      subtitles,
    );

    restoreEpisode.mockResolvedValueOnce({
      ok: true,
      episodeId: input.episodeId,
      restoredSubtitles: false,
    });
    await expect(
      restoreEpisodeFromDrive(drive, { restoreEpisode }, input),
    ).rejects.toThrow(/subtitle restore/);
  });

  it("omits recap when the episode has none", async () => {
    const drive = {
      getMedia: vi.fn(async (id: string) =>
        id === "audio-1" ? res(new Uint8Array([1])) : res("{}"),
      ),
    };
    const daemonApi = { restoreEpisode: restoreStub() };
    await restoreEpisodeFromDrive(drive, daemonApi, episode());
    expect(
      daemonApi.restoreEpisode.mock.calls[0][1].recapBase64,
    ).toBeUndefined();
  });

  it("throws and never posts when a download fails", async () => {
    const drive = { getMedia: vi.fn(async () => res("", false, 403)) };
    const daemonApi = { restoreEpisode: restoreStub() };
    await expect(
      restoreEpisodeFromDrive(drive, daemonApi, episode()),
    ).rejects.toThrow(/Drive 403/);
    expect(daemonApi.restoreEpisode).not.toHaveBeenCalled();
  });
});
