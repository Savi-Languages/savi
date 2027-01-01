/** Mirrors the desktop Anki evidence reducer. Reportability comes from the
 * shared cloud analyzer, never from a card's existence or guessed mastery. */
export interface EvidenceCard {
  ordinal?: number;
  intervalDays: number;
  reps: number;
  queue: number;
}
export interface EvidenceNote {
  fields: Record<string, string>;
  cards: EvidenceCard[];
}
export interface AnkiEvidenceEntry {
  text: string;
  method: string;
  intervalDays: number;
  suspended: boolean;
  reviewed: boolean;
}
export interface AnkiEvidenceSnapshot {
  lang: string;
  observedAtMs: number;
  entries: AnkiEvidenceEntry[];
  truncated: boolean;
}
const preferred = [
  "expression",
  "word",
  "vocabulary",
  "target word",
  "headword",
  "front",
  "sentence",
  "text",
  // Production cards may put Japanese on the answer side. The analyzer still
  // gates language, and a whole sentence stays sentence-level evidence.
  "back",
];
export function cleanAnkiField(raw: string): string {
  let value = "",
    tag = false;
  for (const c of raw) {
    if (c === "<") tag = true;
    else if (c === ">" && tag) tag = false;
    else if (!tag) value += c;
  }
  for (const [entity, char] of [
    ["&lt;", "<"],
    ["&gt;", ">"],
    ["&nbsp;", " "],
    ["&quot;", '"'],
    ["&#39;", "'"],
    ["&amp;", "&"],
  ])
    value = value.split(entity).join(char);
  const out: string[] = [];
  let sep: number | null = null,
    base = 0;
  const chars = [...value];
  for (let i = 0; i < chars.length; i++) {
    const c = chars[i];
    if (c === "[") {
      while (i < chars.length && chars[i] !== "]") i++;
      if (base > 0 && sep !== null) out.splice(sep, 1);
      sep = null;
      base = 0;
    } else if (c === " ") {
      sep = out.length;
      base = 0;
      out.push(c);
    } else {
      out.push(c);
      base++;
    }
  }
  let clean = "",
    depth = 0;
  for (const c of out) {
    if (c === "(" || c === "（") depth++;
    else if (c === ")" || c === "）") depth = Math.max(0, depth - 1);
    else if (!depth) clean += c;
  }
  return clean.trim();
}
function highlighted(raw: string): string[] {
  const found: string[] = [];
  for (const tag of ["b", "strong"]) {
    const pattern = new RegExp(
      `<${tag}(?:\\s[^>]*|)>([\\s\\S]*?)</${tag}>`,
      "gi",
    );
    for (const match of raw.matchAll(pattern))
      found.push(cleanAnkiField(match[1]));
  }
  for (const match of raw.matchAll(/\{\{c\d*::([\s\S]*?)\}\}/g))
    found.push(cleanAnkiField(match[1].split("::")[0]));
  return [...new Set(found)].sort();
}
/** A sentence the learner reviewed is not proof they know each word. */
export function japaneseWord(value: string) {
  const word = value.normalize("NFKC").trim();
  return /^[\p{Script=Han}ぁ-ゖァ-ヺー々〆]{1,32}$/u.test(word) ? word : "";
}

export function matureTargets(notes: EvidenceNote[], minimum = 21) {
  // The read-only desktop exporter needs no per-card preview. Reduce
  // repeated template targets before expanding them into words.
  const found = new Map<string, number>();
  for (const note of notes) {
    const targets = targetsForCard(note);
    const best = new Map<Set<string>, number>();
    for (const card of note.cards) {
      if (skipReason(card, minimum)) continue;
      const words = targets(card);
      if (words)
        best.set(words, Math.max(best.get(words) ?? 0, card.intervalDays));
    }
    for (const [words, days] of best)
      for (const word of words)
        found.set(word, Math.max(found.get(word) ?? 0, days));
  }
  return [...found].sort((a, b) => b[1] - a[1]).map(([word]) => word);
}

/** A local position and a validated target are enough to explain a skip.
 * Never copy the original fields, media or invalid input into the preview. */
export interface TargetEntry {
  source: number;
  card?: number;
  word?: string;
  days?: number;
  reason?: string;
}

// The most mature eligible copy represents the target, even if it comes
// later. This keeps the 180-day filter consistent with the row labels.
export function indexTargets(entries: TargetEntry[]) {
  const best = new Map<string, TargetEntry>();
  let duplicates = 0;
  for (const row of entries) {
    if (!row.word || row.reason) continue;
    const previous = best.get(row.word);
    if (previous) {
      duplicates++;
      if ((previous.days ?? 0) >= (row.days ?? 0)) {
        row.reason = "Duplicate";
        continue;
      }
      previous.reason = "Duplicate";
    }
    best.set(row.word, row);
  }
  const sorted = [...best].sort(
    ([, a], [, b]) => (b.days ?? 0) - (a.days ?? 0),
  );
  return {
    entries,
    duplicates,
    mature: sorted.map(([word]) => word),
    strong: sorted
      .filter(([, row]) => (row.days ?? 0) >= 180)
      .map(([word]) => word),
  };
}

function targetsForCard(note: EvidenceNote) {
  const fields = fieldChoices(note);
  const clozes = new Map<number, Set<string>>();
  let numbered = false;
  for (const field of fields) {
    if (/\{\{c\d*::/i.test(field.raw)) {
      numbered = true;
      // Different fields can hold different cards on a single note.
      for (const m of field.raw.matchAll(/\{\{c(\d+)::([^{}]*?)\}\}/gi)) {
        const ordinal = Number(m[1]) - 1;
        const word = japaneseWord(cleanAnkiField(m[2].split("::")[0]));
        if (!word) continue;
        const words = clozes.get(ordinal) ?? new Set<string>();
        words.add(word);
        clozes.set(ordinal, words);
      }
    } else if (!numbered) {
      const candidates = field.highlighted.length
        ? field.highlighted
        : preferred.indexOf(field.name) < 5
          ? [field.whole]
          : [];
      const words = new Set(candidates.map(japaneseWord).filter(Boolean));
      if (words.size) return () => words;
    }
  }
  return (card: EvidenceCard) =>
    card.ordinal === undefined ? undefined : clozes.get(card.ordinal);
}

function skipReason(card: EvidenceCard, minimum: number) {
  if (card.queue === -1) return "Suspended";
  if (card.queue !== 2 || !Number.isSafeInteger(card.reps) || card.reps < 1)
    return "Not in review";
  if (!Number.isSafeInteger(card.intervalDays)) return "Invalid interval";
  if (card.intervalDays < minimum) return "Under " + minimum + " days";
}

export function inspectTargets(notes: EvidenceNote[], minimum = 21) {
  const entries: TargetEntry[] = [];
  let excluded = 0;
  let skippedCards = 0;
  const append = (entry: TargetEntry) => {
    // Bound repeated templates and highlighted spans on mobile.
    if (entries.length >= 150_000)
      throw Error("Too many Anki targets for a preview");
    entries.push(entry);
  };
  for (const [i, note] of notes.entries()) {
    const source = i + 1;
    const targets = targetsForCard(note);
    let eligible = false;
    if (!note.cards.length) append({ source, reason: "No cards" });
    for (const [j, card] of note.cards.entries()) {
      const position = { source, card: (card.ordinal ?? j) + 1 };
      const words = targets(card);
      const reason = skipReason(card, minimum);
      if (reason || !words?.size) {
        append({ ...position, reason: reason ?? "No Japanese target" });
        skippedCards++;
        continue;
      }
      eligible = true;
      for (const word of words)
        append({ ...position, word, days: card.intervalDays });
    }
    if (!eligible) excluded++;
  }
  return { ...indexTargets(entries), excluded, skippedCards, unit: "notes" };
}

function fieldChoices(note: EvidenceNote) {
  const japanese = (text: string) =>
    /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u.test(text);
  const hasJapanesePrompt = Object.entries(note.fields).some(
    ([key, raw]) =>
      key.toLowerCase() !== "back" &&
      preferred.includes(key.toLowerCase()) &&
      japanese(cleanAnkiField(raw)),
  );
  return preferred.flatMap((name) => {
    const raw = Object.entries(note.fields).find(
      ([key]) => key.toLowerCase() === name,
    )?.[1];
    if (typeof raw !== "string" || raw.length > 100000) return [];
    // Don't send answer/gloss fields when the prompt already supplies Japanese,
    // or when the answer is not Japanese study text at all.
    if (
      name === "back" &&
      (hasJapanesePrompt || !japanese(cleanAnkiField(raw)))
    )
      return [];
    return [
      { name, raw, highlighted: highlighted(raw), whole: cleanAnkiField(raw) },
    ];
  });
}
const bounded = (text: string) => text.length > 0 && [...text].length <= 500;
export function ankiCandidateTexts(notes: EvidenceNote[]): string[] {
  return [
    ...new Set(
      notes.flatMap((note) =>
        note.cards.length
          ? fieldChoices(note)
              .flatMap((f) => [...f.highlighted, f.whole])
              .filter(bounded)
          : [],
      ),
    ),
  ];
}
function score(e: AnkiEvidenceEntry): number[] {
  return [Number(e.reviewed), Number(!e.suspended), e.intervalDays];
}
function compare(a: AnkiEvidenceEntry, b: AnkiEvidenceEntry): number {
  const x = score(a),
    y = score(b);
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
}
// Rust string ordering follows Unicode scalar order, including supplementary
// kanji.
function compareText(a: string, b: string): number {
  const left = [...a],
    right = [...b];
  for (let i = 0; i < Math.min(left.length, right.length); i++) {
    const delta = left[i].codePointAt(0)! - right[i].codePointAt(0)!;
    if (delta) return delta;
  }
  return left.length - right.length;
}
export function buildAnkiSnapshot(
  notes: EvidenceNote[],
  reportable: ReadonlySet<string>,
  observedAtMs: number,
): AnkiEvidenceSnapshot {
  if (!Number.isSafeInteger(observedAtMs) || observedAtMs <= 0)
    throw Error("Invalid Anki observation time");
  const entries = new Map<string, AnkiEvidenceEntry>();
  for (const note of notes) {
    if (!note.cards.length) continue;
    for (const c of note.cards)
      if (
        !Number.isSafeInteger(c.intervalDays) ||
        !Number.isSafeInteger(c.reps) ||
        c.reps < 0 ||
        !Number.isSafeInteger(c.queue)
      )
        throw Error("Anki returned incomplete card scheduling data");
    const active = note.cards.filter((c) => c.queue !== -1),
      source = active.length ? active : note.cards;
    const best = [...source].sort(
      (a, b) =>
        Number(b.reps > 0 && b.intervalDays > 0) -
          Number(a.reps > 0 && a.intervalDays > 0) ||
        Math.max(0, b.intervalDays) - Math.max(0, a.intervalDays),
    )[0];
    const good = (text: string) => bounded(text) && reportable.has(text);
    for (const f of fieldChoices(note)) {
      const targets = f.highlighted.filter(good);
      const choices = targets.length
        ? targets.map((text) => ({ text, method: "highlighted target" }))
        : good(f.whole)
          ? [
              {
                text: f.whole,
                method:
                  preferred.indexOf(f.name) < 5
                    ? "explicit expression"
                    : "whole card prompt",
              },
            ]
          : [];
      if (!choices.length) continue;
      for (const choice of choices) {
        const value = {
          ...choice,
          intervalDays: Math.max(0, best.intervalDays),
          reviewed: best.reps > 0 && best.intervalDays > 0,
          suspended: !active.length,
        };
        const old = entries.get(value.text);
        if (!old || compare(value, old) > 0) entries.set(value.text, value);
      }
      break;
    }
  }
  const candidates = [...entries.values()].sort(
    (a, b) => compare(b, a) || compareText(a.text, b.text),
  );
  const boundedEntries: AnkiEvidenceEntry[] = [];
  let bytes = 0;
  const encoder = new TextEncoder();
  for (const entry of candidates) {
    const size = encoder.encode(JSON.stringify(entry)).length + 1;
    if (boundedEntries.length === 10000 || bytes + size > 1400000) break;
    bytes += size;
    boundedEntries.push(entry);
  }
  return {
    lang: "ja",
    observedAtMs,
    entries: boundedEntries,
    truncated: boundedEntries.length < candidates.length,
  };
}
