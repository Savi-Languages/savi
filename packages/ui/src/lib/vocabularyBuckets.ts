import type { WordsBuckets } from "./types";

// Preserve the strongest evidence when several spellings normalize alike.
export function normalizedBuckets({ buckets }: WordsBuckets, foldCase = false) {
  const words = new Map<string, WordsBuckets["buckets"][string]>();
  for (const [raw, state] of Object.entries(buckets)) {
    if (state !== "known" && state !== "word_box" && state !== "new") continue;
    const form = raw.normalize("NFKC").trim();
    const word = foldCase ? form.toLowerCase() : form;
    const previous = words.get(word);
    if (
      !previous ||
      state === "known" ||
      (state === "word_box" && previous === "new")
    )
      words.set(word, state);
  }
  return words;
}
