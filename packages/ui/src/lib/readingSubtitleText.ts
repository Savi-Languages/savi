import type { ReadingSentence } from "./reading";

export const normalizeCueText = (text: string) =>
  text.replace(/\s+/g, " ").trim();

// Older captures stripped tags while retaining ruby readings and entities.
export function legacyCueText(markup: string) {
  return normalizeCueText(
    markup.replace(/<br\s*\/?\s*>/gi, " ").replace(/<[^>]*>/g, ""),
  );
}

const escapes: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  nbsp: "\u00a0",
  lrm: "\u200e",
  rlm: "\u200f",
  quot: '"',
  apos: "'",
};
const decode = (value: string) =>
  value.replace(
    /&(amp|lt|gt|nbsp|lrm|rlm|quot|apos);/gu,
    (_, name: string) => escapes[name],
  );

/** Read cue text as data. Ruby annotations never become spoken words. */
export function readingSubtitleText(value: string): ReadingSentence {
  let text = "",
    reading = "",
    baseStart = 0,
    offset = 0;
  let inRuby = false,
    inReading = false,
    fallback = false;
  const furigana: NonNullable<ReadingSentence["furigana"]> = [];
  const append = (part: string) => {
    if (fallback) return;
    if (inReading) reading += decode(part);
    else text += decode(part);
  };
  const finishReading = () => {
    const word = text.slice(baseStart).trim();
    if (word && reading.trim())
      furigana.push({ word, reading: reading.trim() });
    baseStart = text.length;
    reading = "";
    inReading = false;
  };
  const tags = /<(\/?[a-z][\w-]*|(?:\d{2}:){1,2}\d{2}\.\d{3})[^<>\n]*>/giu;
  for (const tag of value.matchAll(tags)) {
    append(value.slice(offset, tag.index));
    offset = tag.index + tag[0].length;
    switch (tag[1].toLowerCase()) {
      case "ruby":
        inRuby = true;
        baseStart = text.length;
        break;
      case "rt":
        inReading = inRuby;
        break;
      case "/rt":
        if (inReading) finishReading();
        break;
      case "/ruby":
        if (inReading) finishReading();
        inRuby = fallback = false;
        break;
      case "rp":
        fallback = inRuby;
        break;
      case "/rp":
        fallback = false;
        break;
      case "br":
        append("\n");
        break;
    }
  }
  append(value.slice(offset));
  if (inReading) finishReading();
  return { text: text.trim(), ...(furigana.length ? { furigana } : {}) };
}
