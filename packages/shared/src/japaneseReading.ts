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

// A lookup can return several entries for the same spelling. The first
// entry alone cannot establish which reading the speaker used.
export function uniqueReading(
  surface: string,
  entries: readonly { readings: string[]; kanji?: string[] }[],
) {
  const readings = new Set<string>();
  for (const entry of entries) {
    if (entry.kanji?.length && !entry.kanji.includes(surface)) continue;
    for (const raw of entry.readings) {
      const reading = hiraganaReading(raw.trim());
      if (reading) readings.add(reading);
      if (readings.size > 1) return;
    }
  }
  if (readings.size === 1) return [...readings][0];
}

// Use the verified word and its reading together. The written form alone
// cannot choose a pronunciation or a boundary within a compound.
export function readingNote(word: string, reading?: string | null) {
  if (!reading) return;
  const kana = hiraganaReading(reading.trim());
  if (word === "夕暮れ" && kana === "ゆうぐれ")
    return (
      "In 夕暮れ, 暮れ sounds like ぐれ. Compare 暮れ on its own, " +
      "くれ. The first sound changes from く to ぐ in this compound " +
      "(rendaku)."
    );
  if (word === "切符" && kana === "きっぷ")
    return (
      "Say き, hold a silent beat for the small っ, then release " +
      "ぷ. Keep your lips closed during the pause."
    );
  if (word === "明日" && kana === "あした")
    return (
      "Read 明日 as a whole word, あした. The separate meanings " +
      "of 明 (bright) and 日 (day) do not tell you how to split this " +
      "reading. Other contexts can use あす or みょうにち."
    );
}
