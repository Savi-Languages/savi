import { beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  recent: vi.fn(),
  files: vi.fn(),
  capture: vi.fn(),
  downloads: vi.fn(),
}));
vi.mock("./instances", () => ({
  api: { token: "test" },
  daemonApi: { hasBaseUrl: true, recentRecordings: mocks.recent },
  drive: { recentRecordingAudio: mocks.files, listCaptureFiles: mocks.capture },
}));
vi.mock("./audioSyncSettings", () => ({
  getAudioSync: () => ({ enabled: true }),
}));
vi.mock("./episodeDownloads", () => ({
  nativeEpisodeDownloads: () => ({ recent: mocks.downloads }),
}));
import { discoveryRecordings } from "./discoveryRecordings";
beforeEach(() => {
  vi.resetAllMocks();
  mocks.recent.mockResolvedValue({ episodes: [], next: null });
  mocks.downloads.mockResolvedValue({ episodes: [] });
  mocks.files.mockResolvedValue({ files: [] });
});
it(
  "requests only current pages and " + "opens only the selected capture",
  async () => {
    const props = {
      saviType: "audio",
      saviCaptureId: "cap",
      saviTitle: "Episode 2",
    };
    const file = { id: "one", name: "ep.m4a", appProperties: props };
    mocks.files.mockResolvedValue({ files: [file], nextPageToken: "next" });
    const page = await discoveryRecordings(1);
    expect(mocks.recent).toHaveBeenCalledWith("ja", 1, undefined);
    expect(mocks.files).toHaveBeenCalledWith("ja", 1, undefined);
    expect(mocks.capture).not.toHaveBeenCalled();
    mocks.capture.mockResolvedValue([
      file,
      {
        id: "two",
        name: "ep.sidecar.json",
        appProperties: { ...props, saviType: "sidecar" },
      },
    ]);
    expect((await page.choices[0].open()).drive?.sidecarFileId).toBe("two");
    expect(mocks.capture).toHaveBeenCalledWith("cap");
    await discoveryRecordings(12, page.next);
    expect(mocks.files).toHaveBeenLastCalledWith("ja", 12, "next");
    expect(mocks.recent).toHaveBeenCalledOnce();
    expect(mocks.downloads).toHaveBeenCalledOnce();
  },
);

it(
  "retries a failed source from the same " +
    "page without requesting the others",
  async () => {
    mocks.files.mockRejectedValueOnce(Error("Offline"));
    const first = await discoveryRecordings(12);
    expect(first.retry).toEqual({ drive: "" });
    mocks.files.mockResolvedValue({ files: [], nextPageToken: "later" });
    const recovered = await discoveryRecordings(12, first.retry);
    expect(recovered.warning).toBeUndefined();
    expect(recovered.next).toEqual({ drive: "later" });
    expect(mocks.recent).toHaveBeenCalledOnce();
    expect(mocks.downloads).toHaveBeenCalledOnce();
    expect(mocks.files).toHaveBeenLastCalledWith("ja", 12, undefined);
  },
);
