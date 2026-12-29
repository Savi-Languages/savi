import { useState } from "react";
import {
  exportFile,
  saveToDevice,
  type FileExport,
} from "../../lib/fileExport";
import { readingFile } from "../../lib/readingExport";
import type { ReadingRecord } from "../../lib/reading";
import {
  readingAccountScope,
  type ReadingRepository,
} from "../../lib/readingRepository";
import type { ReaderRun } from "./readerActions";

export function useReaderExports({
  record,
  bookTitle,
  repository,
  tool,
  run,
  setNotice,
  setSettingsError,
}: {
  record: ReadingRecord;
  bookTitle: string;
  repository: ReadingRepository;
  tool: string | null;
  run: ReaderRun;
  setNotice: (message: string) => void;
  setSettingsError: (message: string) => void;
}) {
  const [exporting, setExporting] = useState(false);
  const [prepared, setPrepared] = useState<FileExport>();
  const [exportFault, setExportFault] = useState("");
  const [exported, setExported] = useState(false);
  async function exportText(mode: "save" | "share" | "device" = "save") {
    if (exporting) return;
    setExporting(true);
    await run(
      async () => {
        if (readingAccountScope() !== repository.scope)
          throw Error("Account changed. Reopen this book.");
        const file =
          tool === "Export text" ? prepared : readingFile(record, true, false);
        if (!file) throw Error("Choose an export format first.");
        const { filename, mime, blob } = file;
        if (mode === "device") {
          if (!(await saveToDevice({ filename, mime, blob }))) return;
        } else if (mode === "share") {
          const files = [new File([blob], filename, { type: mime })];
          if (!navigator.canShare?.({ files }))
            throw Error("Sharing is unavailable. Download a copy instead.");
          try {
            await navigator.share({ files, title: bookTitle });
          } catch (e) {
            if (e instanceof DOMException && e.name === "AbortError") return;
            throw e;
          }
        } else await exportFile({ filename, mime, blob });
        if (tool === "Export text") setExported(true);
        else setNotice("Reading export prepared.");
      },
      tool === "Export text" ? setExportFault : setSettingsError,
    );
    setExporting(false);
  }
  function resetExport() {
    setNotice("");
    setExportFault("");
    setExported(false);
    setPrepared(undefined);
  }
  return {
    prepared,
    setPrepared,
    exportFault,
    exporting,
    exported,
    exportText,
    resetExport,
  };
}

export type ReaderExports = ReturnType<typeof useReaderExports>;
