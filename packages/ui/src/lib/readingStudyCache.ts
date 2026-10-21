import { readingAccountScope, withReadingLock, type ReadingRepository } from "./readingRepository";
import type { DictResponse } from "./types";

type Row = { key: string; value: DictResponse | string };
/** Device-only study aids. These never create knowledge, review, or exposure events. */
export class ReadingStudyCache {
  private readonly snapshots = new Map<string, Promise<Row[]>>();
  constructor(private readonly repository: ReadingRepository) {}
  private key(kind: string) { return `account:${this.repository.scope}:reading-study-v1:${kind}`; }
  private checkAccount() {
    if (readingAccountScope() !== this.repository.scope)
      throw Error("Account changed. Reopen this book.");
  }
  private async read<T>(kind: string, parts: string[]): Promise<T | undefined> {
    this.checkAccount();
    const key = this.key(kind);
    let snapshot = this.snapshots.get(key);
    if (!snapshot) {
      snapshot = this.repository.cache.get<Row[]>(key).then((rows) => rows ?? [], () => []);
      this.snapshots.set(key, snapshot);
    }
    const rows = await snapshot;
    this.checkAccount();
    return rows.find((row) => row.key === JSON.stringify(parts))?.value as T | undefined;
  }
  private async save(kind: string, parts: string[], value: Row["value"], limit: number, maxBytes = 1_000_000): Promise<boolean> {
    this.checkAccount();
    const key = this.key(kind);
    return withReadingLock(key, async () => {
      this.checkAccount();
      try {
        const id = JSON.stringify(parts);
        const old = await this.repository.cache.get<Row[]>(key) ?? [];
        this.checkAccount();
        const rows = [...old.filter((row) => row.key !== id), { key: id, value }].slice(-limit);
        // Bound bytes as well as entry count; unusually long entries remain online-only.
        if (JSON.stringify(rows[rows.length - 1]).length > 100_000) return false;
        while (JSON.stringify(rows).length > maxBytes) rows.shift();
        await this.repository.cache.put(key, rows);
        this.snapshots.set(key, Promise.resolve(rows));
        this.checkAccount();
        return true;
      } catch (error) {
        this.checkAccount();
        return false;
      }
    });
  }
  sentenceMeaning(key: string) { return this.read<string>("sentence-meanings-v2", [key]); }
  saveSentenceMeaning(key: string, value: string) {
    return value.trim() ? this.save("sentence-meanings-v2", [key], value, 10000, 8_000_000) : Promise.resolve(false);
  }
  dictionary(lang: string, word: string) { return this.read<DictResponse>("dictionary", [lang, word]); }
  saveDictionary(lang: string, word: string, value: DictResponse) {
    return value.entries.length ? this.save("dictionary", [lang, word], value, 200) : Promise.resolve(false);
  }
  translation(source: string, target: string, sentence: string) {
    return this.read<string>("translations", [source, target, sentence]);
  }
  saveTranslation(source: string, target: string, sentence: string, value: string) {
    // A full episode commonly contains more than 100 complete subtitle
    // thoughts. Keep several episodes' worth without allowing this device-only
    // cache to grow without bound.
    return value.trim() ? this.save("translations", [source, target, sentence], value, 500) : Promise.resolve(false);
  }
}
