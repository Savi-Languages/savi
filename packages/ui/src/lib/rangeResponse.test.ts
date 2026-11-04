import { describe, expect, it } from "vitest";
import { buildRangeResponse, parseRangeHeader } from "./rangeResponse";

/** ArrayBuffer of `n` bytes valued 0,1,2,…,(n-1)%256 — slices are checkable. */
function makeBody(n: number): ArrayBuffer {
  const bytes = new Uint8Array(n);
  for (let i = 0; i < n; i++) bytes[i] = i % 256;
  return bytes.buffer;
}

function bytesOf(body: ArrayBuffer | null): number[] {
  return body === null ? [] : [...new Uint8Array(body)];
}

const SIZE = 1000;
const body = makeBody(SIZE);

describe("buildRangeResponse — no Range header (full request)", () => {
  it("serves 200 with the whole body and range-advertising headers", () => {
    const r = buildRangeResponse(body, null, "audio/mp4");
    expect(r.status).toBe(200);
    expect(r.statusText).toBe("OK");
    expect(r.headers["content-type"]).toBe("audio/mp4");
    expect(r.headers["content-length"]).toBe("1000");
    expect(r.headers["accept-ranges"]).toBe("bytes");
    expect(r.headers["content-range"]).toBeUndefined();
    expect(r.body).toBe(body); // full body is passed through, not copied
  });

  it("defaults the content type when the cached response had none", () => {
    const r = buildRangeResponse(body, null, null);
    expect(r.headers["content-type"]).toBe("application/octet-stream");
  });

  it("serves an empty body as 200 with content-length 0", () => {
    const r = buildRangeResponse(makeBody(0), null, "audio/mp4");
    expect(r.status).toBe(200);
    expect(r.headers["content-length"]).toBe("0");
    expect(bytesOf(r.body)).toEqual([]);
  });
});

describe("buildRangeResponse — closed ranges (bytes=A-B)", () => {
  it("serves bytes=0-99 as a 206 with the first 100 bytes", () => {
    const r = buildRangeResponse(body, "bytes=0-99", "audio/mp4");
    expect(r.status).toBe(206);
    expect(r.statusText).toBe("Partial Content");
    expect(r.headers["content-range"]).toBe("bytes 0-99/1000");
    expect(r.headers["content-length"]).toBe("100");
    expect(r.headers["accept-ranges"]).toBe("bytes");
    expect(r.headers["content-type"]).toBe("audio/mp4");
    const got = bytesOf(r.body);
    expect(got).toHaveLength(100);
    expect(got[0]).toBe(0);
    expect(got[99]).toBe(99);
  });

  it("serves the iOS playback probe bytes=0-1 (2 bytes)", () => {
    const r = buildRangeResponse(body, "bytes=0-1", "audio/mp4");
    expect(r.status).toBe(206);
    expect(r.headers["content-range"]).toBe("bytes 0-1/1000");
    expect(r.headers["content-length"]).toBe("2");
    expect(bytesOf(r.body)).toEqual([0, 1]);
  });

  it("serves a single mid-file byte (bytes=500-500)", () => {
    const r = buildRangeResponse(body, "bytes=500-500", "audio/mp4");
    expect(r.headers["content-range"]).toBe("bytes 500-500/1000");
    expect(bytesOf(r.body)).toEqual([500 % 256]);
  });

  it("serves the last byte (bytes=999-999)", () => {
    const r = buildRangeResponse(body, "bytes=999-999", "audio/mp4");
    expect(r.status).toBe(206);
    expect(r.headers["content-range"]).toBe("bytes 999-999/1000");
    expect(bytesOf(r.body)).toEqual([999 % 256]);
  });

  it("clamps an end beyond the body to size-1 (bytes=900-2000)", () => {
    const r = buildRangeResponse(body, "bytes=900-2000", "audio/mp4");
    expect(r.status).toBe(206);
    expect(r.headers["content-range"]).toBe("bytes 900-999/1000");
    expect(r.headers["content-length"]).toBe("100");
  });

  it("accepts a case-insensitive unit token (RFC 9110)", () => {
    const r = buildRangeResponse(body, "Bytes=0-9", "audio/mp4");
    expect(r.status).toBe(206);
    expect(r.headers["content-range"]).toBe("bytes 0-9/1000");
  });

  it("tolerates surrounding whitespace in the header value", () => {
    const r = buildRangeResponse(body, "  bytes=0-9  ", "audio/mp4");
    expect(r.status).toBe(206);
  });
});

describe("buildRangeResponse — open-ended ranges (bytes=A-)", () => {
  it("serves bytes=100- from 100 through the end", () => {
    const r = buildRangeResponse(body, "bytes=100-", "audio/mp4");
    expect(r.status).toBe(206);
    expect(r.headers["content-range"]).toBe("bytes 100-999/1000");
    expect(r.headers["content-length"]).toBe("900");
    const got = bytesOf(r.body);
    expect(got[0]).toBe(100);
    expect(got).toHaveLength(900);
  });

  it("serves bytes=0- as a 206 of the entire body", () => {
    const r = buildRangeResponse(body, "bytes=0-", "audio/mp4");
    expect(r.status).toBe(206);
    expect(r.headers["content-range"]).toBe("bytes 0-999/1000");
    expect(r.headers["content-length"]).toBe("1000");
  });
});

describe("buildRangeResponse — suffix ranges (bytes=-N)", () => {
  it("serves bytes=-500 as the last 500 bytes", () => {
    const r = buildRangeResponse(body, "bytes=-500", "audio/mp4");
    expect(r.status).toBe(206);
    expect(r.headers["content-range"]).toBe("bytes 500-999/1000");
    expect(r.headers["content-length"]).toBe("500");
    expect(bytesOf(r.body)[0]).toBe(500 % 256);
  });

  it("serves a suffix longer than the body as the whole body", () => {
    const r = buildRangeResponse(body, "bytes=-1500", "audio/mp4");
    expect(r.status).toBe(206);
    expect(r.headers["content-range"]).toBe("bytes 0-999/1000");
    expect(r.headers["content-length"]).toBe("1000");
  });

  it("rejects a zero-length suffix (bytes=-0) as unsatisfiable", () => {
    const r = buildRangeResponse(body, "bytes=-0", "audio/mp4");
    expect(r.status).toBe(416);
  });
});

describe("buildRangeResponse — unsatisfiable ranges → 416", () => {
  it.each(["bytes=1000-", "bytes=1000-1000", "bytes=2000-3000"])(
    "start at/past the size: %s",
    (header) => {
      const r = buildRangeResponse(body, header, "audio/mp4");
      expect(r.status).toBe(416);
      expect(r.statusText).toBe("Range Not Satisfiable");
      expect(r.headers["content-range"]).toBe("bytes */1000");
      expect(r.headers["content-length"]).toBe("0");
      expect(r.body).toBeNull();
    },
  );

  it("any positional range on an empty body is unsatisfiable", () => {
    const empty = makeBody(0);
    expect(buildRangeResponse(empty, "bytes=0-", "audio/mp4").status).toBe(416);
    expect(buildRangeResponse(empty, "bytes=0-10", "audio/mp4").status).toBe(
      416,
    );
    expect(buildRangeResponse(empty, "bytes=-5", "audio/mp4").status).toBe(416);
    expect(
      buildRangeResponse(empty, "bytes=0-", "audio/mp4").headers[
        "content-range"
      ],
    ).toBe("bytes */0");
  });
});

describe(
  "buildRangeResponse — " + "malformed/unsupported headers → 200 full",
  () => {
    it.each([
      "bites=0-99", // wrong unit
      "bytes=", // nothing after the unit
      "bytes=-", // no positions at all
      "bytes=a-b", // non-numeric
      "bytes=5", // missing dash
      "bytes=0-1,5-9", // multipart ranges unsupported → ignored
      "bytes=5-2", // end before start → invalid spec, header ignored
      "bytes = 0-99", // illegal internal whitespace
      "0-99", // missing unit entirely
    ])("%s falls back to a 200 full response", (header) => {
      const r = buildRangeResponse(body, header, "audio/mp4");
      expect(r.status).toBe(200);
      expect(r.headers["content-length"]).toBe("1000");
      expect(bytesOf(r.body)).toHaveLength(1000);
    });
  },
);

describe("parseRangeHeader", () => {
  it("returns null for an absent header", () => {
    expect(parseRangeHeader(null, SIZE)).toBeNull();
  });

  it("parses the three RFC forms to inclusive offsets", () => {
    expect(parseRangeHeader("bytes=0-99", SIZE)).toEqual({ start: 0, end: 99 });
    expect(parseRangeHeader("bytes=100-", SIZE)).toEqual({
      start: 100,
      end: 999,
    });
    expect(parseRangeHeader("bytes=-500", SIZE)).toEqual({
      start: 500,
      end: 999,
    });
  });

  it("flags out-of-bounds starts as unsatisfiable", () => {
    expect(parseRangeHeader("bytes=1000-", SIZE)).toBe("unsatisfiable");
  });
});
