import { it, expect } from "vitest";
import { encodeReadingWav } from "./readingLocalTools";
it("encodes bounded original PCM samples as a playable mono WAV", () => {
  const bytes = encodeReadingWav(new Float32Array([-2, -1, 0, 0.5, 1, 2]));
  const v = new DataView(bytes.buffer);
  expect(new TextDecoder().decode(bytes.slice(0, 4))).toBe("RIFF");
  expect(v.getUint32(4, true)).toBe(bytes.length - 8);
  expect(v.getUint16(22, true)).toBe(1);
  expect(v.getUint32(24, true)).toBe(16000);
  expect(v.getInt16(44, true)).toBe(-32767);
  expect(v.getInt16(50, true)).toBe(16384);
  expect(v.getUint32(40, true)).toBe(12);
});
