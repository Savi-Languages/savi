/**
 * Normalize pronunciation guides, never the original passage or dictionary key.
 */
export function hiraganaReading(reading: string): string {
  return reading
    .normalize("NFKC")
    .normalize("NFD")
    .replace(/[\u30a1-\u30f6\u30fd]/g, (char) =>
      String.fromCharCode(char.charCodeAt(0) - 0x60),
    )
    .normalize("NFC");
}
