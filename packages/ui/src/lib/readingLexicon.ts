import type { DictEntry, DictResponse } from "./types";

interface Pack {
  version: number;
  lang: string;
  forms: Record<string, number[]>;
  entries: DictEntry[];
}
/**
 * Public dictionary only. Knowledge state and personal notes are never part of
 * this index.
 */
export class ReadingLexicon {
  readonly pack: Pack;
  constructor(value: unknown) {
    const pack = value as Pack;
    if (
      pack?.version !== 1 ||
      pack.lang !== "ja" ||
      !Array.isArray(pack.entries) ||
      !pack.forms ||
      typeof pack.forms !== "object" ||
      Array.isArray(pack.forms)
    )
      throw Error("This dictionary file is not supported. Download it again.");
    this.pack = pack;
  }
  lookup(term: string): DictResponse {
    const ids = Object.prototype.hasOwnProperty.call(this.pack.forms, term)
      ? this.pack.forms[term]
      : [];
    return {
      lang: "ja",
      term,
      entries: ids.map((id) => this.pack.entries[id]).filter(Boolean),
    };
  }
  longest(text: string): DictResponse | null {
    const chars = [...text].slice(0, 8);
    for (let length = chars.length; length > 0; length--) {
      const result = this.lookup(chars.slice(0, length).join(""));
      if (result.entries.length) return result;
    }
    return null;
  }
}
