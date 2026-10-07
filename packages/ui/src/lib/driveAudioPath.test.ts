import { describe, expect, it } from "vitest";
import {
  DRIVE_AUDIO_PREFIX,
  driveAudioFileId,
  driveAudioUrl,
} from "./driveAudioPath";

describe("driveAudioFileId", () => {
  it("extracts the file id from a drive-audio path", () => {
    expect(driveAudioFileId(`${DRIVE_AUDIO_PREFIX}1AbC-xyz`)).toBe("1AbC-xyz");
    expect(
      driveAudioFileId(
        `${DRIVE_AUDIO_PREFIX}${encodeURIComponent("id with space")}`,
      ),
    ).toBe("id with space");
  });

  it("is null for non-drive paths, empty ids, or nested paths", () => {
    expect(driveAudioFileId("/v2/episodes/x/audio")).toBeNull();
    expect(driveAudioFileId(DRIVE_AUDIO_PREFIX)).toBeNull();
    // no traversal
    expect(driveAudioFileId(`${DRIVE_AUDIO_PREFIX}a/b`)).toBeNull();
  });

  it("round-trips with driveAudioUrl", () => {
    const url = driveAudioUrl("file-123");
    expect(url).toBe("/drive-audio/file-123");
    expect(driveAudioFileId(new URL(`https://x.test${url}`).pathname)).toBe(
      "file-123",
    );
  });
});
