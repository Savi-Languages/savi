import { formatDuration } from "./format";
import { prepareEpisodeReading } from "./episodeReadingLibrary";
import type { ReadingDocument, ReadingSummary } from "./reading";
import { ReadingRepository, readingAccountScope } from "./readingRepository";
import { recordingSources } from "./recordingSources";
import { resolveSidecar } from "./audioSource";
import type { WatchReviewItem } from "./watchReview";
import { searchKey } from "./transcriptSearch";

export function savedPassages(
  books: ReadingSummary[],
  docs: Map<string, ReadingDocument>,
  query: string,
) {
  const needle = searchKey(query);
  return books.flatMap((book) => {
    const doc = docs.get(book.id);
    return [...new Set(book.progress.bookmarks)].flatMap((index) => {
      const line = doc?.sentences[index];
      const source = book.source?.showTitle;
      const title =
        source && !book.title.includes(source)
          ? source + " · " + book.title
          : book.title;
      const label =
        "Passage " +
        (index + 1) +
        (line?.startMs != null ? " · " + formatDuration(line.startMs) : "");
      return searchKey(
        [title, book.author, label, line?.text].join(" "),
      ).includes(needle)
        ? [{ id: book.id, lang: book.lang, title, index, label, line }]
        : [];
    });
  });
}

export function exactSavedLine(
  doc: ReadingDocument,
  index: number,
  text: string,
  listen: boolean,
) {
  if (!text || doc.sentences[index]?.text !== text)
    throw Error("The original line is no longer available.");
  return {
    page: "reading" as const,
    bookId: doc.id,
    encounter: { index, text, listen },
  };
}

export async function savedDestination(item: WatchReviewItem, listen: boolean) {
  const repo = new ReadingRepository();
  const check = () => {
    if (repo.scope !== readingAccountScope()) throw Error("Account changed.");
  };
  const book = /^reading:([0-9a-f-]{36}):(\d+)$/i.exec(item.episodeId);
  if (book) {
    const doc =
      (await repo.cachedDocument(book[1])) ??
      (await repo.open(book[1])).record.document;
    check();
    if (doc.id !== book[1]) throw Error("Source changed.");
    return exactSavedLine(doc, Number(book[2]), item.lineText, listen);
  }
  for await (const ep of recordingSources(item.episodeId, null, item.lang)) {
    check();
    try {
      const sidecar = await resolveSidecar(ep);
      check();
      const matches = sidecar.lines.filter(
        (l) => l.sourceStartMs === item.lineStartMs && l.text === item.lineText,
      );
      if (matches.length !== 1) continue;
      const cue = matches[0];
      const { document: doc } = await prepareEpisodeReading(repo, ep, {
        text: cue.text,
        startMs: cue.startMs,
        endMs: cue.endMs,
        sourceCue: {
          index: cue.index,
          startMs: cue.sourceStartMs,
          endMs: cue.sourceStartMs + cue.endMs - cue.startMs,
        },
      });
      check();
      const index = doc.sentences.findIndex(
        (s) =>
          s.sourceCue?.index === cue.index &&
          s.sourceCue.startMs === cue.sourceStartMs &&
          s.startMs === cue.startMs &&
          s.endMs === cue.endMs,
      );
      return exactSavedLine(doc, index, item.lineText, listen);
    } catch {
      check();
    }
  }
  throw Error("The original recording is unavailable.");
}
