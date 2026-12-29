import {
  japaneseWord,
  matureTargets,
  inspectTargets,
  type EvidenceNote,
} from "./ankiKnowledgeSnapshot";
import { guardAccount } from "./accountSubject";
import { api } from "./instances";
import type { WordListRow } from "./types";

type ReadCollection = (
  file: File,
  signal: AbortSignal,
) => Promise<{ notes: EvidenceNote[] }>;

let readCollection: ReadCollection | undefined;
export function configureVocabularyImport(reader: ReadCollection) {
  readCollection = reader;
}
export const acceptsCollection = () => !!readCollection;

export async function importVocabulary(file: File, signal: AbortSignal) {
  signal.throwIfAborted();
  if (file.name.toLowerCase().endsWith(".txt")) {
    if (file.size > 1_000_000) throw Error("Use a word list under 1 MB.");
    const lines = (await file.text())
      .split(/\r?\n/)
      .filter((line) => line.trim());
    signal.throwIfAborted();
    const words = lines.map(japaneseWord).filter(Boolean);
    const mature = [...new Set(words)];
    return {
      mature,
      strong: [] as string[],
      duplicates: words.length - mature.length,
      excluded: lines.length - words.length,
      unit: "lines",
    };
  }
  if (!readCollection) throw Error("Use a .txt list, one word per line.");
  const { notes } = await readCollection(file, signal);
  signal.throwIfAborted();
  return { ...inspectTargets(notes), strong: matureTargets(notes, 180) };
}

// A suggestion is never a word event. Favor evidence across multiple days
// and a high recall floor across senses over a burst of repetitions.
export function checkCandidates(words: WordListRow[]) {
  const score = (w: WordListRow) =>
    Math.min(w.exposureDays, 10) / 10 +
    (w.retrievability ?? w.proficiency) +
    Math.min(w.stability ?? 0, 21) / 21;
  const ranked = words
    .filter((w) => w.bucket !== "known" && japaneseWord(w.lemma))
    .sort((a, b) => score(b) - score(a) || b.exposures - a.exposures);
  return [...new Set(ranked.map((w) => w.lemma))].slice(0, 10);
}

/** Stats also counts mature review senses. The raw buckets alone miss
 * those promotions. Only load this index on explicit demand. */
export async function knownForImport(
  signal: AbortSignal,
  existing?: Record<string, WordListRow["bucket"]>,
) {
  const check = guardAccount(api);
  const buckets = existing ?? (await api.wordsBuckets("ja")).buckets;
  check();
  const known = new Set(
    Object.keys(buckets).filter((word) => buckets[word] === "known"),
  );
  let offset = 0;
  let total: number | undefined;
  do {
    check();
    signal.throwIfAborted();
    const page = await api.wordsList("ja", {
      bucket: "known",
      sort: "alpha",
      limit: 200,
      offset,
    });
    check();
    signal.throwIfAborted();
    if (
      page.offset !== offset ||
      !Number.isSafeInteger(page.total) ||
      (total !== undefined && page.total !== total) ||
      (page.total > offset && !page.words.length)
    )
      throw Error("The known list changed. Refresh your preview.");
    for (const word of page.words) {
      if (word.bucket !== "known") throw Error("Unexpected known list.");
      known.add(word.lemma.normalize("NFKC").trim());
    }
    total = page.total;
    offset += page.words.length;
  } while (offset < total);
  return new Set([...known].map((w) => w.normalize("NFKC").trim()));
}

/** Also covers servers whose /buckets only projects explicit actions. */
export async function studyVocabulary(signal: AbortSignal) {
  const check = guardAccount(api);
  const { buckets } = await api.wordsBuckets("ja");
  check();
  const known = await knownForImport(signal, buckets);
  check();
  const combined = { ...buckets };
  for (const lemma of known) combined[lemma] = "known";
  return { buckets: combined };
}

export async function saveKnown(
  words: string[],
  signal: AbortSignal,
  onSaved: (word: string) => void,
  ids = new Map<string, string>(),
) {
  const check = guardAccount(api);
  if (!api.token) throw Error("Sign in to save your words.");
  // One event per confirmed word, with bounded batches and stable IDs
  // across retries. This is the same action as the individual Known button.
  const list = [...new Set(words)];
  for (let i = 0; i < list.length; i += 100) {
    check();
    signal.throwIfAborted();
    const now = Date.now();
    const batch = list.slice(i, i + 100);
    for (const lemma of batch)
      if (!ids.has(lemma)) ids.set(lemma, crypto.randomUUID());
    const actions = batch.map((lemma) => ({
      id: ids.get(lemma)!,
      lang: "ja",
      kind: "marked_known",
      lemma,
      occurredAtMs: now,
      createdAtMs: now,
    }));
    const response = await api.postEvents({ actions });
    check();
    signal.throwIfAborted();
    if (response.stored !== actions.length) {
      const known = await knownForImport(signal);
      if (batch.some((word) => !known.has(word)))
        throw Error("Refresh known words to check the remaining entries.");
    }
    for (const action of actions) onSaved(action.lemma);
  }
}
