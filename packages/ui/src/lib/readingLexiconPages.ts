import { ReadingLexicon } from "./readingLexicon";
import type { DictEntry } from "./types";

const pageCount = 256;
const pageFor = (term: string) => (term.codePointAt(0) ?? 0) % pageCount;

export interface ReadingLexiconPages {
  data: Blob;
  ends: number[];
}

// Every candidate for a longest-prefix lookup starts with the same Unicode
// code point. One page therefore holds the entire lookup, including its senses.
export async function buildReadingLexiconPages(
  dictionary: ReadingLexicon,
  progress?: (completed: number) => void,
): Promise<ReadingLexiconPages> {
  if (typeof CompressionStream === "undefined")
    throw Error("This device uses the original offline dictionary.");
  const { forms, entries } = dictionary.pack;
  const groups: string[][] = Array.from({ length: pageCount }, () => []);
  for (const term of Object.keys(forms)) groups[pageFor(term)].push(term);
  const pages: Blob[] = [];
  const ends: number[] = [];
  let end = 0;
  for (const group of groups) {
    const pageEntries: DictEntry[] = [];
    const pageForms: Record<string, number[]> = Object.create(null);
    const localIds = new Map<number, number>();
    for (const term of group) {
      pageForms[term] = forms[term].map((id) => {
        let local = localIds.get(id);
        if (local === undefined) {
          local = pageEntries.length;
          localIds.set(id, local);
          pageEntries.push(entries[id]);
        }
        return local;
      });
    }
    if (group.length) {
      const json = JSON.stringify({
        version: 1,
        lang: "ja",
        entries: pageEntries,
        forms: pageForms,
      });
      const compressed = new Blob([json])
        .stream()
        .pipeThrough(new CompressionStream("gzip"));
      const page = await new Response(compressed).blob();
      pages.push(page);
      end += page.size;
    }
    ends.push(end);
    progress?.(ends.length / pageCount);
  }
  return { data: new Blob(pages), ends };
}

export class PagedReadingLexicon {
  private recent = new Map<number, ReadingLexicon>();
  constructor(private pages: ReadingLexiconPages) {
    const { data, ends } = pages;
    if (
      !(data instanceof Blob) ||
      data.size === 0 ||
      !Array.isArray(ends) ||
      ends.length !== pageCount ||
      ends[pageCount - 1] !== data.size ||
      ends.some(
        (end, i) => !Number.isSafeInteger(end) || end < (ends[i - 1] ?? 0),
      )
    )
      throw Error("The saved dictionary index is incomplete.");
  }

  private async page(term: string) {
    const id = pageFor(term);
    const cached = this.recent.get(id);
    if (cached) return cached;
    const { ends, data } = this.pages;
    const start = ends[id - 1] ?? 0;
    if (ends[id] === start) return;
    const stream = data
      .slice(start, ends[id])
      .stream()
      .pipeThrough(new DecompressionStream("gzip"));
    const dictionary = new ReadingLexicon(await new Response(stream).json());
    if (this.recent.size >= 4) {
      const oldest = this.recent.keys().next().value;
      if (oldest !== undefined) this.recent.delete(oldest);
    }
    this.recent.set(id, dictionary);
    return dictionary;
  }

  async lookup(term: string) {
    return (
      (await this.page(term))?.lookup(term) ?? { lang: "ja", term, entries: [] }
    );
  }

  async longest(text: string) {
    return (await this.page(text))?.longest(text) ?? null;
  }
}
