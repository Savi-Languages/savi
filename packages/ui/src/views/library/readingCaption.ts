import { episodeNumbers } from "../../lib/episodeDisplay";
import type { ReadingSummary } from "../../lib/reading";

// Imported episodes often have a display title that already includes
// the show. Keep the original record untouched for search and sync.
export function readingCaption(book: ReadingSummary) {
  const title = book.title.trim();
  const author = book.author?.trim() || "";
  if (!book.source) return { title, series: title === author ? "" : author };
  const series = book.source.showTitle.trim() || author;
  const code = /^(.+?)\s+S(\d+)E(\d+)$/i.exec(title);
  if (code && (!series || series === code[1] || series === title)) {
    return {
      title: code[1],
      series: "Season " + Number(code[2]) + " · Episode " + Number(code[3]),
    };
  }
  if (series && title.startsWith(series + " — ")) {
    return { title: title.slice(series.length + 3), series };
  }
  return { title, series: title === series ? "" : series };
}

export function seriesName(book: ReadingSummary) {
  const series = book.source?.showTitle || book.title;
  return series === book.title && /\sS\d+E\d+$/i.test(book.title)
    ? readingCaption(book).title
    : series;
}

export function localTitle(book: ReadingSummary, series = seriesName(book)) {
  const title = book.title;
  const local = title.startsWith(series + " — ")
    ? title.slice(series.length + 3)
    : title.startsWith(series + " ")
      ? title.slice(series.length + 1)
      : title;
  const { number, season, firstSeason } = episodeNumbers(local);
  if (!number) return local;
  return firstSeason ? number : season + " · " + number;
}
