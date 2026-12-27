/** QA-only, seven-minute PCM audio. Short quiet tones make decoder output
 * observable without looping personal media or creating account history. */
export function sleepTimerFixture(): Blob {
  const rate = 8_000;
  const samples = rate * 420;
  const buffer = new ArrayBuffer(44 + samples * 2);
  const view = new DataView(buffer);
  const text = (offset: number, value: string) => {
    for (let i = 0; i < value.length; i++)
      view.setUint8(offset + i, value.charCodeAt(i));
  };
  text(0, "RIFF");
  view.setUint32(4, buffer.byteLength - 8, true);
  text(8, "WAVEfmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, "data");
  view.setUint32(40, samples * 2, true);
  for (let i = 0; i < samples; i++) {
    const t = i / rate;
    view.setInt16(
      44 + i * 2,
      t % 60 < 0.5 ? Math.round(600 * Math.sin(t * 2 * Math.PI * 440)) : 0,
      true,
    );
  }
  return new Blob([buffer], { type: "audio/wav" });
}
