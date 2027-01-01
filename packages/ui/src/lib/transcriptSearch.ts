import type { ReadingSentence } from "./reading";
import { hiraganaReading } from "./readingFurigana";
import type { AnnotatedToken } from "./types";

type Form =
  | "Dictionary hint"
  | "Text"
  | "Reading"
  | "Base form"
  | "Translation"
  | "Pattern";
export type Passage = Pick<
  ReadingSentence,
  "text" | "sourceCue" | "startMs" | "endMs"
> & {
  index: number;
  lang: string;
  surface: string;
  readings: string[];
  translation?: string;
  translated: string;
  lemmas: string[];
  baseForms: string[];
  baseOffsets?: number[];
};
export type PassageMatch = Passage & { match: Form; hint?: string };
export const PASSAGE_QUOTE_LIMIT = 360;

export function searchKey(value: string) {
  return hiraganaReading(value).toLowerCase().replace(/\s+/gu, " ").trim();
}

function pronunciation(
  text: string,
  guides: { word: string; reading: string }[],
) {
  let position = 0;
  let value = "";
  for (const { word, reading } of guides) {
    const at = text.indexOf(word, position);
    if (at < 0 || !word) continue;
    value += text.slice(position, at) + reading;
    position = at + word.length;
  }
  return value + text.slice(position);
}

export function indexPassage(
  line: ReadingSentence,
  index: number,
  lang: string,
  annotations?: readonly AnnotatedToken[],
  translation?: string,
): Passage {
  const { text, startMs, endMs, sourceCue } = line;
  const tokens =
    annotations?.map((t) => t.text).join("") === text ? annotations : undefined;
  // An analyzer can cover only part of an imported line's readings.
  const readings = [tokens, line.words].map((row) =>
    pronunciation(
      text,
      (row ?? []).flatMap((t) =>
        t.reading ? [{ word: t.text, reading: t.reading }] : [],
      ),
    ),
  );
  if (line.furigana?.length) readings.push(pronunciation(text, line.furigana));
  const surface = searchKey(text);
  // Keep positions aligned with reportable forms before deduplicating.
  // Short passages are quoted in full and need no extra index.
  const baseOffsets: number[] | undefined =
    tokens && text.length > PASSAGE_QUOTE_LIMIT ? [] : undefined;
  let offset = 0;
  const lemmas = tokens
    ? tokens.flatMap((t) => {
        const start = offset;
        offset += t.text.length;
        if (!t.lemma || t.reportable === false) return [];
        baseOffsets?.push(start);
        return [t.lemma];
      })
    : line.words?.length
      ? line.words.map((w) => searchKey(w.text)).filter((w) => /\p{L}/u.test(w))
      : Array.from(surface.matchAll(/[\p{L}\p{M}]+/gu), (m) => m[0]);
  return {
    text,
    index,
    lang,
    startMs,
    endMs,
    sourceCue,
    translation,
    surface,
    readings: [
      ...new Set(
        readings
          .filter((reading) => reading !== text)
          .map((reading) => searchKey(reading).replace(/\s/g, "")),
      ),
    ],
    translated: searchKey(translation ?? ""),
    lemmas: [...new Set(lemmas)],
    baseForms: tokens ? lemmas.map(searchKey) : [],
    baseOffsets,
  };
}

// Imported text can lack analyzer tokens. Expand a dictionary-form query
// conservatively without treating guessed stems as knowledge evidence.
function conjugations(term: string) {
  const forms = new Set<string>();
  if (/^\p{L}{2,}(ar|er|ir)$/u.test(term)) {
    const stem = term.slice(0, -2);
    const endings = term.endsWith("ar")
      ? "o as a amos áis an é aste ó asteis aron " +
        "aba abas ábamos abais aban ando ado"
      : "o es e emos imos éis ís en í iste ió isteis ieron " +
        "ía ías íamos íais ían iendo ido";
    for (const ending of endings.split(" ")) forms.add(stem + ending);
  }
  const japanese = new Set<string>();
  if (
    /[\p{Script=Han}\p{Script=Hiragana}].+[うくぐすつぬぶむる]$/u.test(term) ||
    /^\p{Script=Han}[うくぐすつぬぶむる]$/u.test(term)
  ) {
    const stem = term.slice(0, -1);
    const last = term.slice(-1);
    const bases = [
      stem + "いきぎしちにびみり"["うくぐすつぬぶむる".indexOf(last)],
    ];
    if (last === "る") bases.push(stem);
    for (const base of bases) {
      for (const ending of ["ます", "ました", "ません", "ましょう"])
        japanese.add(base + ending);
      // Keep inflection guesses out of the learner's assessed vocabulary.
      const past = term.endsWith("行く")
        ? "った"
        : (
            {
              く: "いた",
              ぐ: "いだ",
              す: "した",
              む: "んだ",
              ぶ: "んだ",
              ぬ: "んだ",
              う: "った",
              つ: "った",
              る: "った",
            } as Record<string, string>
          )[last];
      const addPast = (suffix: string) => {
        japanese.add(stem + suffix);
        japanese.add(
          stem + suffix.slice(0, -1) + (suffix.endsWith("だ") ? "で" : "て"),
        );
      };
      addPast(past);
      if (
        last === "る" &&
        /[いきしちにひみりぎじびぴえけせてねへめれげぜべぺ]$/u.test(stem)
      )
        addPast("た");
    }
  }
  return { forms, japanese };
}

// A definition points to possible uses. It does not establish the sense
// in the original sentence, so keep it distinct from a translation.
export function definitionHints(
  meanings: ReadonlyMap<string, string[]> | undefined,
  query: string,
) {
  const hints = new Map<string, string>();
  const words = (s: string) => searchKey(s).match(/[\p{L}\p{M}\p{N}]+/gu);
  const parts = words(query);
  if (!parts?.length || query.includes("…") || query.includes("..."))
    return hints;
  for (const [word, glosses] of meanings ?? []) {
    const gloss = glosses.find((g) => {
      const tokens = words(g);
      return tokens && parts.every((w) => tokens.includes(w));
    });
    if (gloss) hints.set(searchKey(word), word + " · " + gloss);
  }
  return hints;
}

// A search index offset isn't a source-text offset. Folding kana and
// whitespace can change the length of the entire prefix. Resolve an anchor
// only for the few long quotes being returned, never for the full library.
export function passageAnchor(line: PassageMatch, query: string) {
  const needle = searchKey(query);
  let at = line.surface.indexOf(needle);
  if (line.match === "Pattern") {
    at = line.surface.indexOf(needle.split("...")[0].trim());
  } else if (line.match === "Base form" && at < 0) {
    const start = line.baseOffsets?.[line.baseForms.indexOf(needle)];
    if (start !== undefined) return start;
    const { forms, japanese } = conjugations(needle);
    const variants = /^es(-|$)/i.test(line.lang)
      ? line.lemmas.filter((word) => forms.has(word))
      : /^ja(-|$)/i.test(line.lang)
        ? japanese
        : [];
    for (const form of variants) {
      const hit = line.surface.indexOf(form);
      if (hit >= 0 && (at < 0 || hit < at)) at = hit;
    }
  }
  // Translations and readings may have no aligned span in the source.
  if (at < 0) return 0;
  let low = 0;
  let high = line.text.length;
  while (high - low > 1) {
    const mid = Math.floor((low + high) / 2);
    if (searchKey(line.text.slice(0, mid)).length <= at) low = mid;
    else high = mid;
  }
  return low;
}

export function searchPassages(
  lines: readonly Passage[],
  query: string,
  known?: Pick<ReadonlySet<string>, "has">,
  hints?: ReadonlyMap<string, string>,
): PassageMatch[] {
  const needle = searchKey(query);
  const kana = needle.replace(/\s/g, "");
  const parts = needle.split(/…|\.{3}/u).map((s) => s.trim());
  const pattern = parts.length > 1 && parts.every(Boolean);
  const { forms, japanese } = conjugations(needle);
  const latin = /^\p{Script=Latin}/u.test(needle);
  // An English translation is a meaning hint. Keep prefixes ("rained")
  // without matching inside "train". Original text, readings and scripts
  // without spaces still support fragments anywhere in the line.
  function inTranslation(value: string) {
    let at = value.indexOf(needle);
    while (at >= 0) {
      if (!latin || at === 0) return true;
      const before = value.slice(Math.max(0, at - 2), at);
      if (!/[\p{Script=Latin}\p{M}\p{N}]$/u.test(before)) return true;
      at = value.indexOf(needle, at + 1);
    }
    return false;
  }
  function match(line: Passage): Form | undefined {
    if (!needle || line.surface.includes(needle)) return "Text";
    if (pattern) {
      let cursor = 0;
      for (const part of parts) {
        const at = line.surface.indexOf(part, cursor);
        if (at === -1) return;
        cursor = at + part.length;
      }
      return "Pattern";
    }
    if (line.readings.some((reading) => reading.includes(kana)))
      return "Reading";
    if (line.baseForms.includes(needle)) return "Base form";
    if (
      !line.baseForms.length &&
      forms.size &&
      /^es(-|$)/i.test(line.lang) &&
      line.lemmas.some((word) => forms.has(word))
    )
      return "Base form";
    if (
      !line.baseForms.length &&
      japanese.size &&
      /^ja(-|$)/i.test(line.lang)
    ) {
      for (const form of japanese)
        if (line.surface.includes(form)) return "Base form";
    }
    if (inTranslation(line.translated)) return "Translation";
  }
  const results: PassageMatch[] = [];
  for (const line of lines) {
    const form = match(line);
    let hint: string | undefined;
    if (!form && hints?.size) {
      for (const word of line.lemmas) {
        hint = hints.get(searchKey(word));
        if (hint) break;
      }
      if (!hint && !line.baseForms.length && line.lang.startsWith("ja")) {
        for (const [term, value] of hints) {
          if (
            term.length >= 2 &&
            /\p{Script=Han}/u.test(term) &&
            line.surface.includes(term)
          ) {
            hint = value;
            break;
          }
        }
      }
    }
    if (!form && !hint) continue;
    if (
      known &&
      (!line.baseForms.length ||
        line.lemmas.filter((word) => !known.has(word)).length !== 1)
    )
      continue;
    results.push({
      ...line,
      match: form ?? "Dictionary hint",
      ...(hint ? { hint } : {}),
    });
  }
  return results;
}
