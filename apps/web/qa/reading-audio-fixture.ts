// Shared synthetic audio for the preview and delayed-range playback tests.
export function readingWavFixture() {
  const rate = 16000,
    length = 12 * rate,
    buffer = new ArrayBuffer(44 + length * 2),
    v = new DataView(buffer),
    write = (offset: number, text: string) => {
      for (let i = 0; i < text.length; i++)
        v.setUint8(offset + i, text.charCodeAt(i));
    };
  write(0, "RIFF");
  v.setUint32(4, 36 + length * 2, true);
  write(8, "WAVEfmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  write(36, "data");
  v.setUint32(40, length * 2, true);
  for (let i = 0; i < length; i++)
    v.setInt16(
      44 + i * 2,
      Math.sin((i / rate) * Math.PI * 2 * 440) * 1000,
      true,
    );
  return new Blob([buffer], { type: "audio/wav" });
}
