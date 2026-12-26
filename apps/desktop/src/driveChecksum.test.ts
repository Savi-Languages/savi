import { expect, it } from "vitest";
import { md5Hex } from "./driveChecksum";

// Reference checksums generated with Node's createHash("md5").
it.each([
  [0, "d41d8cd98f00b204e9800998ecf8427e"],
  [1, "8666683506aacd900bbd5a74ac4edf68"],
  [55, "89c649173fc633686b8404276ec08f82"],
  [56, "2dfc073e6ec7d2a2238812b056c87735"],
  [63, "a776fda397e4c17c0c0192b523033c62"],
  [64, "b947a1ca03d9986dea8170430c07a98f"],
  [65, "2ad859dba46a943c864af83bda251737"],
  [120, "53660471e2a95d79ea149a2c25a6fa61"],
  [1024, "e1f5858ccc3492416af3ae216e634d3c"],
] as const)("matches the byte checksum for a %i-byte view", (size, expected) => {
  const input = Uint8Array.from({ length: size + 7 }, (_, i) => i & 255);
  expect(md5Hex(input.subarray(3, size + 3))).toBe(expected);
});
