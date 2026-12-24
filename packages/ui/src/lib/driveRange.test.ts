import { describe, expect, it } from "vitest";
import {
  DRIVE_AUDIO_MIME,
  driveAudioHeaders,
  planDriveRange,
  upstreamRangeHeader,
} from "./driveRange";

const TOTAL = 5000;

describe("planDriveRange", () => {
  it("serves the whole file when there is no Range header", () => {
    expect(planDriveRange(null, TOTAL)).toEqual({ kind: "full" });
  });

  it("parses an explicit byte range", () => {
    expect(planDriveRange("bytes=0-1023", TOTAL)).toEqual({
      kind: "range",
      start: 0,
      end: 1023,
    });
  });

  it("clamps an open-ended range to the last byte", () => {
    expect(planDriveRange("bytes=4000-", TOTAL)).toEqual({
      kind: "range",
      start: 4000,
      end: 4999,
    });
  });

  it("resolves a suffix range against the total", () => {
    expect(planDriveRange("bytes=-500", TOTAL)).toEqual({
      kind: "range",
      start: 4500,
      end: 4999,
    });
  });

  it("reports a start past the end as unsatisfiable", () => {
    expect(planDriveRange("bytes=9000-", TOTAL)).toEqual({
      kind: "unsatisfiable",
      total: TOTAL,
    });
  });

  it("falls back to the whole file when the size lookup failed", () => {
    // Unknown total: a 206 we cannot describe is worse than a plain 200.
    expect(planDriveRange("bytes=0-1023", null)).toEqual({ kind: "full" });
  });
});

describe("upstreamRangeHeader", () => {
  it("asks Drive for exactly the planned window", () => {
    expect(upstreamRangeHeader({ kind: "range", start: 10, end: 99 })).toBe(
      "bytes=10-99",
    );
  });

  it("asks for the whole file otherwise", () => {
    expect(upstreamRangeHeader({ kind: "full" })).toBeNull();
  });
});

describe("driveAudioHeaders", () => {
  // The regression this module exists for: cloning Drive's cross-origin headers
  // dropped Content-Range (not CORS-safelisted), producing a 206 that <audio>
  // rejected with "no supported source was found".
  it("ALWAYS states Content-Range for a range plan", () => {
    const headers = driveAudioHeaders(
      { kind: "range", start: 0, end: 1023 },
      TOTAL,
    );
    expect(headers["content-range"]).toBe("bytes 0-1023/5000");
  });

  it("sets Content-Length to the slice length, not the file length", () => {
    const headers = driveAudioHeaders(
      { kind: "range", start: 0, end: 1023 },
      TOTAL,
    );
    expect(headers["content-length"]).toBe("1024");
  });

  it("forces the media MIME Drive does not send", () => {
    expect(driveAudioHeaders({ kind: "full" }, TOTAL)["content-type"]).toBe(
      DRIVE_AUDIO_MIME,
    );
    expect(DRIVE_AUDIO_MIME).toBe("audio/mp4");
  });

  it(
    "advertises range support and the " + "full length for a whole-file plan",
    () => {
      const headers = driveAudioHeaders({ kind: "full" }, TOTAL);
      expect(headers["accept-ranges"]).toBe("bytes");
      expect(headers["content-length"]).toBe("5000");
      expect(headers["content-range"]).toBeUndefined();
    },
  );

  it("claims neither ranges nor a length when the size is unknown", () => {
    const headers = driveAudioHeaders({ kind: "full" }, null);
    expect(headers["accept-ranges"]).toBeUndefined();
    expect(headers["content-length"]).toBeUndefined();
    expect(headers["content-type"]).toBe(DRIVE_AUDIO_MIME);
  });

  it("marks both complete and partial media private and no-store", () => {
    for (const headers of [
      driveAudioHeaders({ kind: "range", start: 0, end: 9 }, TOTAL),
      driveAudioHeaders({ kind: "full" }, TOTAL),
      driveAudioHeaders({ kind: "full" }, null),
    ]) {
      expect(headers["cache-control"]).toBe("private, no-store");
    }
  });

  it("never forwards upstream noise (content-disposition et al.)", () => {
    const headers = driveAudioHeaders(
      { kind: "range", start: 0, end: 9 },
      TOTAL,
    );
    expect(Object.keys(headers).sort()).toEqual([
      "accept-ranges",
      "cache-control",
      "content-length",
      "content-range",
      "content-type",
    ]);
  });
});
