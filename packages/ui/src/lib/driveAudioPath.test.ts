import { describe, expect, it } from "vitest";
import { DRIVE_AUDIO_PREFIX, driveAudioFileId, driveAudioUrl, driveHlsFileId, driveHlsUrl } from "./driveAudioPath";

describe("driveAudioFileId", () => {
  it("extracts the file id from a drive-audio path", () => {
    expect(driveAudioFileId(`${DRIVE_AUDIO_PREFIX}1AbC-xyz`)).toBe("1AbC-xyz");
    expect(driveAudioFileId(`${DRIVE_AUDIO_PREFIX}${encodeURIComponent("id with space")}`)).toBe(
      "id with space",
    );
  });

  it("is null for non-drive paths, empty ids, or nested paths", () => {
    expect(driveAudioFileId("/v2/episodes/x/audio")).toBeNull();
    expect(driveAudioFileId(DRIVE_AUDIO_PREFIX)).toBeNull();
    expect(driveAudioFileId(`${DRIVE_AUDIO_PREFIX}a/b`)).toBeNull(); // no traversal
  });

  it("round-trips with driveAudioUrl", () => {
    const url = driveAudioUrl("file-123");
    expect(url).toBe("/drive-audio/file-123");
    expect(driveAudioFileId(new URL(`https://x.test${url}`).pathname)).toBe("file-123");
  });
});

describe("the HLS playlist path (Apple WebKit)", () => {
  it("names the same Drive file and carries the known duration", () => {
    expect(driveHlsUrl("file-123", 1_800_023)).toBe("/drive-hls/file-123.m3u8?durationMs=1800023");
    expect(driveHlsUrl("file-123", null)).toBe("/drive-hls/file-123.m3u8");
  });

  it("parses back to the file id, and nothing else matches", () => {
    const url = new URL(`https://x.test${driveHlsUrl("id with space", 5)}`);
    expect(driveHlsFileId(url.pathname)).toBe("id with space");
    expect(driveHlsFileId("/drive-hls/abc")).toBeNull(); // no .m3u8
    expect(driveHlsFileId("/drive-hls/.m3u8")).toBeNull();
    expect(driveHlsFileId("/drive-hls/a/b.m3u8")).toBeNull();
    expect(driveHlsFileId("/drive-audio/abc.m3u8")).toBeNull();
    // And the audio proxy never mistakes a playlist for media.
    expect(driveAudioFileId(url.pathname)).toBeNull();
  });
});
