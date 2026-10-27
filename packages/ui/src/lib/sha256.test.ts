import { describe, expect, it } from "vitest";
import { sha256Hex } from "./sha256";

describe("sha256Hex", () => {
  it("matches the standard test vectors", () => {
    expect(sha256Hex("")).toBe(
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    );
    expect(sha256Hex("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
    // Two blocks.
    expect(
      sha256Hex("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"),
    ).toBe("248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1");
  });

  it(
    "agrees with WebCrypto on UTF-8 input, " + "at every padding boundary",
    async () => {
      const samples = [
        "ingest:Go Live Your Way/S01E15",
        "番組/第3話 — 字幕",
        "x".repeat(55),
        "x".repeat(56),
        "y".repeat(64),
        "z".repeat(119),
      ];
      for (const s of samples) {
        const digest = await crypto.subtle.digest(
          "SHA-256",
          new TextEncoder().encode(s),
        );
        const hex = Array.from(new Uint8Array(digest), (b) =>
          b.toString(16).padStart(2, "0"),
        ).join("");
        expect(sha256Hex(s), s).toBe(hex);
      }
    },
  );
});
