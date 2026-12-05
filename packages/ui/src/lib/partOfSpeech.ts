/** Older dictionaries send JMdict enum names alongside human-readable tags. */
export function partOfSpeechLabel(value: string): string {
  if (value === "CommonNoun") return "noun";
  if (value === "SuruVerb") return "する verb";
  if (!/^[A-Z][a-z][A-Za-z0-9]*$/.test(value)) return value;
  return value.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase();
}
