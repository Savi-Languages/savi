export const readingTokens = [
  { text: "🌅" },
  { text: "夕暮れ", reading: "ユウグレ" },
  { text: "に" },
  { text: "切符" },
  { text: "を買う。" },
  { text: "明日", reading: "アシタ" },
  { text: "も" },
  { text: "明日", reading: "アス" },
  { text: "も。" },
];
export const readingLine = readingTokens.map((token) => token.text).join("");

export function readingEntry(term: string) {
  const readings =
    term === "切符"
      ? ["キップ"]
      : term === "明日"
        ? ["あした", "あす"]
        : ["ゆうぐれ"];
  return {
    lang: "ja",
    term,
    entries: [{ kanji: [term], readings, senses: [] }],
    kanji: [],
  };
}
