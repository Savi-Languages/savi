import { portableReadingJson, type ReadingRecord } from "./reading";
import type { FileExport } from "./fileExport";

export function readingFile(
  record: ReadingRecord,
  json: boolean,
  bookmarks: boolean,
  translations?: ReadonlyMap<number, string>,
): FileExport {
  const { document: doc, progress } = record;
  const name =
    Array.from(doc.title.replace(/[\\/:*?"<>|]/g, "_"))
      .slice(0, 60)
      .join("") || "Reading";
  const saved = new Set(bookmarks ? progress.bookmarks : []);
  const mime = json ? "application/json" : "text/plain;charset=utf-8";
  const text = json
    ? portableReadingJson(doc, {
        bookmarks: bookmarks ? Array.from(saved) : undefined,
        translations,
      })
    : doc.sentences
        .map(({ text }, index) => {
          const line = (saved.has(index) ? "[Saved] " : "") + text;
          const english = translations?.get(index);
          return english ? line + "\n" + english : line;
        })
        .join("\n");
  return {
    filename: name + (json ? ".json" : ".txt"),
    mime,
    blob: new Blob([text], { type: mime }),
  };
}
