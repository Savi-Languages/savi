import type { EvidenceNote } from "@ui/lib/ankiKnowledgeSnapshot";
export interface AnkiCollectionSource {
  notes: EvidenceNote[];
  observedAtMs: number;
}
export async function readAnkiCollectionFile(
  file: File,
  signal: AbortSignal,
): Promise<AnkiCollectionSource> {
  signal.throwIfAborted();
  if (
    !file.name.toLowerCase().endsWith(".colpkg") &&
    file.name.toLowerCase() !== "collection.apkg"
  )
    throw Error(
      "Choose a full collection.colpkg export, not an individual deck.",
    );
  if (file.size > 64 * 1024 * 1024)
    throw Error("Export your collection without media, under 64 MB.");
  const bytes = await file.arrayBuffer();
  signal.throwIfAborted();
  const worker = new Worker(
    new URL("./ankiCollection.worker.ts", import.meta.url),
    { type: "module" },
  );
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      worker.terminate();
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
    };
    const abort = () => {
      cleanup();
      reject(new DOMException("Anki import cancelled", "AbortError"));
    };
    const timer = setTimeout(() => {
      cleanup();
      reject(
        Error(
          "Anki collection took too long to read. Export your full " +
            "collection without media or refresh from desktop Savi.",
        ),
      );
    }, 30000);
    signal.addEventListener("abort", abort, { once: true });
    worker.onmessage = (event) => {
      cleanup();
      event.data.error
        ? reject(Error(event.data.error))
        : resolve(event.data.source);
    };
    worker.onerror = () => {
      cleanup();
      reject(
        Error(
          "This Anki collection could not be read. Export with support for " +
            "older Anki versions.",
        ),
      );
    };
    worker.postMessage(bytes, [bytes]);
  });
}
