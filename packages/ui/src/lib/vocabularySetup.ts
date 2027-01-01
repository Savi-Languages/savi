import {
  japaneseWord,
  indexTargets,
  type TargetEntry,
  inspectTargets,
  type EvidenceNote,
} from "./ankiKnowledgeSnapshot";
import { guardAccount, hasLiveSession } from "./accountSubject";
import { ApiError } from "./api/errors";
import { api } from "./instances";
import { withRequestTimeout } from "./requestTimeout";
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
export const vocabularyFileTypes = () =>
  acceptsCollection() ? ".colpkg,.apkg,.txt" : ".txt";

export class VocabularyFileError extends Error {}
class ImportSessionError extends Error {}

export function needsSignIn(error: unknown) {
  return (
    error instanceof ImportSessionError ||
    (error instanceof ApiError && error.status === 401)
  );
}

function requireSession() {
  if (!hasLiveSession(api.token ?? ""))
    throw new ImportSessionError("Sign in to save your words.");
}

export async function importVocabulary(file: File, signal: AbortSignal) {
  signal.throwIfAborted();
  const name = file.name.toLowerCase();
  if (name.endsWith(".txt")) {
    if (file.size > 1_000_000)
      throw new VocabularyFileError("Use a word list under 1 MB.");
    const lines = (await withRequestTimeout(() => file.text())).split(/\r?\n/);
    signal.throwIfAborted();
    const entries: TargetEntry[] = [];
    let excluded = 0;
    for (const [index, line] of lines.entries()) {
      if (!line.trim()) continue;
      const source = index + 1;
      const word = japaneseWord(line);
      if (word) entries.push({ source, word });
      else {
        entries.push({ source, reason: "No Japanese target" });
        excluded++;
      }
    }
    return { ...indexTargets(entries), excluded, unit: "lines" };
  }
  if (!readCollection)
    throw new VocabularyFileError("Use a .txt list, one word per line.");
  if (!name.endsWith(".colpkg") && name !== "collection.apkg")
    throw new VocabularyFileError(
      "Choose a full Anki collection or a .txt list.",
    );
  let notes: EvidenceNote[];
  try {
    ({ notes } = await readCollection(file, signal));
  } catch {
    signal.throwIfAborted();
    throw new VocabularyFileError(
      "Export a full Anki collection without media, under 64 MB. " +
        "Try compatibility mode for older Anki versions.",
    );
  }
  signal.throwIfAborted();
  try {
    const result = inspectTargets(notes);
    return { ...result, excluded: result.skippedCards, unit: "cards" };
  } catch {
    throw new VocabularyFileError(
      "Too many targets to preview. Try a shorter word list.",
    );
  }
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
  fresh = false,
) {
  signal.throwIfAborted();
  const check = guardAccount(api);
  const buckets =
    existing ??
    (await withRequestTimeout(() => api.wordsBuckets("ja"))).buckets;
  check();
  const known = new Set(
    Object.keys(buckets).filter((word) => buckets[word] === "known"),
  );
  let offset = 0;
  let total: number | undefined;
  do {
    check();
    signal.throwIfAborted();
    const page = await withRequestTimeout(() =>
      api.wordsList(
        "ja",
        {
          bucket: "known",
          sort: "alpha",
          limit: 200,
          offset,
        },
        fresh,
      ),
    );
    check();
    signal.throwIfAborted();
    if (
      page.offset !== offset ||
      !Number.isSafeInteger(page.total) ||
      offset + page.words.length > page.total ||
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

/** Import is additive. Keep even tracked New and Word Box entries intact.
 * Ask for review-only promotions too, then cover older servers via /list. */
export async function importStandings(signal: AbortSignal) {
  signal.throwIfAborted();
  requireSession();
  const check = guardAccount(api);
  const { buckets, review } = await withRequestTimeout(() =>
    api.wordsBuckets("ja", true),
  );
  check();
  const known =
    review?.lang === "ja"
      ? new Set(
          Object.keys(buckets)
            .filter((w) => buckets[w] === "known")
            .map((word) => word.normalize("NFKC").trim()),
        )
      : await knownForImport(signal, buckets, true);
  check();
  signal.throwIfAborted();
  const tracked = new Set(
    Object.keys(buckets).map((word) => word.normalize("NFKC").trim()),
  );
  const fresh = (word: string) => !known.has(word) && !tracked.has(word);
  return { known, fresh };
}

export async function previewVocabulary(file: File, signal: AbortSignal) {
  const check = guardAccount(api);
  const result = await importVocabulary(file, signal);
  check();
  const status = result.mature.length ? await importStandings(signal) : null;
  check();
  signal.throwIfAborted();
  const fresh = (word: string) => status?.fresh(word) ?? false;
  const mature = result.mature.filter(fresh);
  const strong = result.strong.filter(fresh);
  const known = result.mature.filter((word) => status?.known.has(word)).length;
  const inProgress = result.mature.length - mature.length - known;
  for (const row of result.entries) {
    if (row.reason || !row.word || fresh(row.word)) continue;
    row.reason = status?.known.has(row.word) ? "Already known" : "In progress";
  }
  return { ...result, mature, strong, known, inProgress };
}

/** Also covers servers whose /buckets only projects explicit actions. */
export async function studyVocabulary(signal: AbortSignal) {
  signal.throwIfAborted();
  const check = guardAccount(api);
  const { buckets } = await withRequestTimeout(() => api.wordsBuckets("ja"));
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
  onExisting?: (word: string, recovered: boolean) => void,
) {
  const check = guardAccount(api);
  // One event per confirmed word, with bounded batches and stable IDs
  // across retries. This is the same action as the individual Known button.
  const list = [...new Set(words)];
  for (let i = 0; i < list.length; i += 100) {
    check();
    signal.throwIfAborted();
    requireSession();
    let batch = list.slice(i, i + 100);
    if (onExisting) {
      // An import can span multiple requests. Respect another device's
      // changes between batches, including a flag set while offline.
      const { known, fresh } = await importStandings(signal);
      check();
      signal.throwIfAborted();
      requireSession();
      for (const word of batch)
        if (!fresh(word)) onExisting(word, ids.has(word) && known.has(word));
      batch = batch.filter(fresh);
      if (!batch.length) continue;
    }
    const now = Date.now();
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
    const response = await withRequestTimeout(() =>
      api.postEvents({ actions }),
    );
    check();
    signal.throwIfAborted();
    if (response.stored !== actions.length) {
      const known = onExisting
        ? (await importStandings(signal)).known
        : await knownForImport(signal);
      check();
      signal.throwIfAborted();
      let remaining = false;
      for (const word of batch) {
        if (known.has(word)) onSaved(word);
        else remaining = true;
      }
      if (remaining)
        throw Error("Refresh known words to check the remaining entries.");
      continue;
    }
    for (const action of actions) onSaved(action.lemma);
  }
}
