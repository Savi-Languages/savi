import type { ReadingDocument } from "./reading";
import { readingContext } from "./readerAssistant";
import { matchesTrackLanguage } from "./languageTag";
import {
  readingAccountScope,
  withReadingLock,
  type ReadingRepository,
} from "./readingRepository";
import type { DictResponse } from "./types";

import type { RangeWord } from "./readerDictionary";
import type { WordExamples } from "./wordExamples";

type Selection = { text: string; words: RangeWord[] };
type Row = {
  key: string;
  value: DictResponse | string | Selection | WordExamples;
};
function storedRows(rows: unknown): Row[] {
  return Array.isArray(rows)
    ? rows.filter((row) => typeof row?.key === "string")
    : [];
}

function strings(values: unknown) {
  return Array.isArray(values) && values.every((v) => typeof v === "string");
}

function validDictionary(dict: DictResponse, lang: string, term: string) {
  // Earlier direct lookups did not always include echoed request fields.
  return (
    (dict?.term === undefined || dict.term === term) &&
    (dict?.lang === undefined ||
      (typeof dict.lang === "string" &&
        !!dict.lang &&
        matchesTrackLanguage(dict.lang, lang))) &&
    Array.isArray(dict?.entries) &&
    dict.entries.every(
      (entry) =>
        strings(entry?.readings) &&
        (entry.kanji === undefined || strings(entry.kanji)) &&
        Array.isArray(entry.senses) &&
        entry.senses.every(
          (sense) => strings(sense?.glosses) && strings(sense.pos),
        ),
    )
  );
}
// Different repository wrappers can address the same IndexedDB account.
const revisions = new Map<string, number>();
type Snapshot = {
  revision: number;
  rows: Promise<Row[]>;
  settled?: Row[];
};
/**
 * Device-only study aids. These never create knowledge, review, or exposure
 * events.
 */
export class ReadingStudyCache {
  private readonly snapshots = new Map<string, Snapshot>();
  constructor(private readonly repository: ReadingRepository) {}
  private key(kind: string) {
    return `account:${this.repository.scope}:reading-study-v1:${kind}`;
  }
  private checkAccount() {
    if (readingAccountScope() !== this.repository.scope)
      throw Error("Account changed. Reopen this book.");
  }
  private async read<T>(kind: string, parts: string[]): Promise<T | undefined> {
    this.checkAccount();
    const key = this.key(kind);
    let snapshot = this.snapshots.get(key);
    const revision = revisions.get(key) ?? 0;
    const id = JSON.stringify(parts);
    // A different tab can populate a miss without changing our revision.
    // Reuse hits and coalesce concurrent lookups into one persistent read.
    if (
      !snapshot ||
      snapshot.revision !== revision ||
      (snapshot.settled && !snapshot.settled.some((row) => row.key === id))
    ) {
      const pending = this.repository.cache
        .get<Row[]>(key)
        .then(storedRows, () => {
          if (this.snapshots.get(key)?.rows === pending)
            this.snapshots.delete(key);
          return [];
        });
      snapshot = { revision, rows: pending };
      this.snapshots.set(key, snapshot);
    }
    const rows = await snapshot.rows;
    snapshot.settled = rows;
    this.checkAccount();
    return rows.find((row) => row.key === id)?.value as T | undefined;
  }
  private updateSnapshot(key: string, rows: Row[]) {
    const revision = (revisions.get(key) ?? 0) + 1;
    revisions.set(key, revision);
    this.snapshots.set(key, {
      revision,
      rows: Promise.resolve(rows),
      settled: rows,
    });
  }

  private async save(
    kind: string,
    parts: string[],
    value: Row["value"],
    limit: number,
  ): Promise<boolean> {
    this.checkAccount();
    const key = this.key(kind);
    return withReadingLock(key, async () => {
      this.checkAccount();
      try {
        const id = JSON.stringify(parts);
        const old = storedRows(await this.repository.cache.get<Row[]>(key));
        this.checkAccount();
        const rows = [
          ...old.filter((row) => row.key !== id),
          { key: id, value },
        ].slice(-limit);
        // Bound bytes as well as entry count; unusually long entries remain
        // online-only.
        if (JSON.stringify(rows[rows.length - 1]).length > 100_000)
          return false;
        while (JSON.stringify(rows).length > 1_000_000) rows.shift();
        await this.repository.cache.put(key, rows);
        this.updateSnapshot(key, rows);
        this.checkAccount();
        return true;
      } catch (error) {
        this.checkAccount();
        return false;
      }
    });
  }
  async selection(key: string, load: () => Promise<Selection>) {
    const kind = "selected-kana-v1";
    const old = await this.read<Selection>(kind, [key]);
    if (old) return old;
    const value = await load();
    if (value.text.trim()) await this.save(kind, [key], value, 64);
    return value;
  }
  async examples(key: string, load: () => Promise<WordExamples>) {
    const kind = "word-examples-v1";
    const old = await this.read<WordExamples>(kind, [key]);
    if (old) return old;
    const value = await load();
    if (value.examples.length) await this.save(kind, [key], value, 32);
    return value;
  }
  async dictionary(lang: string, word: string) {
    const dict = await this.read<DictResponse>("dictionary", [lang, word]);
    return dict && validDictionary(dict, lang, word) ? dict : undefined;
  }
  dictionaryMeanings(lang: string) {
    return this.dictionaryIndex(lang, "meanings");
  }
  dictionaryReadings(lang: string) {
    return this.dictionaryIndex(lang, "readings");
  }
  private async dictionaryIndex(lang: string, field: "meanings" | "readings") {
    this.checkAccount();
    const rows = await this.repository.cache.get<Row[]>(this.key("dictionary"));
    this.checkAccount();
    const index = new Map<string, string[]>();
    for (const row of storedRows(rows)) {
      try {
        const parts = JSON.parse(row.key);
        if (!Array.isArray(parts) || parts.length !== 2) continue;
        const [source, term] = parts;
        if (
          typeof source !== "string" ||
          !source ||
          !matchesTrackLanguage(source, lang) ||
          typeof term !== "string" ||
          !term.trim()
        )
          continue;
        const dict = row.value as DictResponse;
        if (!validDictionary(dict, source, term)) continue;
        // Earlier direct lookups can lack echoed fields. Only reuse their
        // readings for the exact language under which they were saved.
        if (
          (!dict.term || !dict.lang) &&
          (field !== "readings" || source !== lang)
        )
          continue;
        if (dict.lang && !matchesTrackLanguage(dict.lang, lang)) continue;
        const values = dict.entries.flatMap((entry) =>
          field === "readings"
            ? entry.readings
            : entry.senses.flatMap((s) => s.glosses),
        );
        if (values.length) index.set(term, values);
      } catch {
        // A malformed cache entry must not block text search.
      }
    }
    return index;
  }
  async removeDictionary(lang: string, word: string) {
    this.checkAccount();
    const key = this.key("dictionary");
    return withReadingLock(key, async () => {
      this.checkAccount();
      const rows = storedRows(await this.repository.cache.get<Row[]>(key));
      this.checkAccount();
      const id = JSON.stringify([lang, word]);
      const remaining = rows.filter((row) => row.key !== id);
      await this.repository.cache.put(key, remaining);
      this.updateSnapshot(key, remaining);
      this.checkAccount();
    });
  }
  saveDictionary(lang: string, word: string, value: DictResponse) {
    return value.entries.length
      ? this.save("dictionary", [lang, word], value, 200)
      : Promise.resolve(false);
  }
  // One bounded read even for a book with thousands of passages.
  async bookTranslations(doc: ReadingDocument) {
    const translations = await this.translationIndex();
    return translations(doc);
  }

  private async translationRows() {
    this.checkAccount();
    const rows = storedRows(
      await this.repository.cache.get<Row[]>(this.key("translations")),
    );
    this.checkAccount();
    return rows;
  }

  // Search never warms the translation provider. Only exact subtitle keys
  // are eligible, even if a contextual book entry contains the same text.
  async episodeTranslations(source: string, target: string, texts: string[]) {
    const keys = new Map<string, string>();
    for (const text of texts) {
      const value = text.trim();
      if (value) keys.set(JSON.stringify([source, target, value]), value);
    }
    const result = new Map<string, string>();
    for (const row of await this.translationRows()) {
      const text = keys.get(row.key);
      if (text && typeof row.value === "string" && row.value.trim())
        result.set(text, row.value);
    }
    this.checkAccount();
    return result;
  }

  async translationIndex() {
    const rows = await this.translationRows();
    return (doc: ReadingDocument) => {
      this.checkAccount();
      const result = new Map<number, string>();
      for (const row of rows) {
        if (typeof row.value !== "string" || !row.value.trim()) continue;
        try {
          const [source, target, key] = JSON.parse(row.key);
          if (source !== doc.lang || target !== "en") continue;
          const [version, id, index, input] = JSON.parse(key);
          if (
            version !== "contextual-translation-v4" ||
            !Number.isInteger(index) ||
            id !== "reading:" + doc.id + ":" + index ||
            input.lang !== doc.lang ||
            !doc.sentences[index] ||
            doc.sentences[index].text !== input.sentence
          )
            continue;
          if (
            [false, true].some(
              (full) =>
                readingContext(doc.sentences, index, full) === input.context,
            )
          )
            result.set(index, row.value);
        } catch {
          // Older versions also stored plain sentences without a book ID.
        }
      }
      return result;
    };
  }

  translation(source: string, target: string, sentence: string) {
    return this.read<string>("translations", [source, target, sentence]);
  }
  saveTranslation(
    source: string,
    target: string,
    sentence: string,
    value: string,
  ) {
    // A full episode commonly contains more than 100 complete subtitle
    // thoughts. Keep several episodes' worth without allowing this device-only
    // cache to grow without bound.
    return value.trim()
      ? this.save("translations", [source, target, sentence], value, 500)
      : Promise.resolve(false);
  }
}
