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
/**
 * Device-only study aids. These never create knowledge, review, or exposure
 * events.
 */
export class ReadingStudyCache {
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
    const rows = await this.repository.cache
      .get<Row[]>(this.key(kind))
      .catch(() => undefined);
    this.checkAccount();
    return rows?.find((row) => row.key === JSON.stringify(parts))?.value as
      T | undefined;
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
        const old = (await this.repository.cache.get<Row[]>(key)) ?? [];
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
  dictionary(lang: string, word: string) {
    return this.read<DictResponse>("dictionary", [lang, word]);
  }
  saveDictionary(lang: string, word: string, value: DictResponse) {
    return value.entries.length
      ? this.save("dictionary", [lang, word], value, 200)
      : Promise.resolve(false);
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
    return value.trim()
      ? this.save("translations", [source, target, sentence], value, 100)
      : Promise.resolve(false);
  }
}
