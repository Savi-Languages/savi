import { ReadingLexicon } from "./readingLexicon";
import {
  buildReadingLexiconPages,
  PagedReadingLexicon,
  type ReadingLexiconPages,
} from "./readingLexiconPages";
import manifest from "../assets/reading-dictionary/manifest.json";

let lexicon: ReadingLexicon | PagedReadingLexicon | null = null;
let checked = false;
const key = manifest.sha256;
const pagesKey = key + ":pages:1";
async function storage<T = void>(
  mode: IDBTransactionMode,
  action: (store: IDBObjectStore) => IDBRequest<T> | void,
): Promise<T | undefined> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("savi-public-reading-dictionary", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("packs");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return new Promise((resolve, reject) => {
    const tx = db.transaction("packs", mode);
    let request: IDBRequest<T> | void;
    try {
      request = action(tx.objectStore("packs"));
    } catch (error) {
      tx.abort();
      db.close();
      reject(error);
      return;
    }
    tx.oncomplete = () => {
      db.close();
      resolve(request?.result);
    };
    tx.onerror = tx.onabort = () => {
      db.close();
      reject(
        Error("Device storage is unavailable. Free some space and retry."),
      );
    };
  });
}
function replace(bytes: ArrayBuffer | null, pages?: ReadingLexiconPages) {
  return storage("readwrite", (store) => {
    store.clear();
    if (bytes) store.put(bytes, key);
    if (pages) store.put(pages, pagesKey);
  });
}
async function parse(bytes: ArrayBuffer) {
  if (bytes.byteLength !== manifest.bytes)
    throw Error("Dictionary download was incomplete. Try again.");
  const digest = [
    ...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
  ]
    .map((n) => n.toString(16).padStart(2, "0"))
    .join("");
  if (digest !== key)
    throw Error("Dictionary verification failed. Try downloading again.");
  const stream = new Blob([bytes])
    .stream()
    .pipeThrough(new DecompressionStream("gzip"));
  const raw = await new Response(stream).arrayBuffer();
  if (raw.byteLength !== manifest.uncompressedBytes)
    throw Error("Dictionary size did not match.");
  return new ReadingLexicon(JSON.parse(new TextDecoder().decode(raw)));
}
async function loadOriginal() {
  const bytes = await storage<ArrayBuffer>("readonly", (s) => s.get(key));
  lexicon = bytes ? await parse(bytes) : null;
  if (!(lexicon instanceof ReadingLexicon)) return;
  // Existing installations can study immediately after decoding. Prepare
  // future cold starts entirely on the device, without another download.
  const original = lexicon;
  setTimeout(() => {
    if (lexicon !== original) return;
    void buildReadingLexiconPages(original)
      .then(async (pages) => {
        await storage("readwrite", (store) => {
          const installed = store.getKey(key);
          installed.onsuccess = () => {
            if (installed.result !== undefined) store.put(pages, pagesKey);
          };
        });
        if (lexicon === original) lexicon = new PagedReadingLexicon(pages);
      })
      .catch(() => {
        // The original pack still works when additional storage is unavailable.
      });
  }, 0);
}
async function ensure() {
  if (checked) return;
  checked = true;
  const pages = await storage<ReadingLexiconPages>("readonly", (store) =>
    store.get(pagesKey),
  );
  if (pages) {
    try {
      lexicon = new PagedReadingLexicon(pages);
      return;
    } catch {
      // Interrupted or older derived indexes can be rebuilt from the original.
    }
  }
  await loadOriginal();
}
async function handle(type: string, value: string, id: number) {
  if (type === "install") {
    const response = await fetch(value);
    if (!response.ok || !response.body)
      throw Error(
        "Dictionary could not download. Check your connection and retry.",
      );
    const reader = response.body.getReader();
    const bytes = new Uint8Array(manifest.bytes);
    let received = 0;
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      if (received + next.value.length > bytes.length) {
        await reader.cancel();
        throw Error("Dictionary download exceeded its expected size.");
      }
      bytes.set(next.value, received);
      received += next.value.length;
      self.postMessage({
        id,
        progress: Math.round((received / bytes.length) * 90),
      });
    }
    if (received !== bytes.length)
      throw Error("Dictionary download was incomplete. Try again.");
    const parsed = await parse(bytes.buffer);
    let lastProgress = 90;
    const pages = await buildReadingLexiconPages(parsed, (fraction) => {
      const progress = 91 + Math.floor(fraction * 8);
      if (progress !== lastProgress) self.postMessage({ id, progress });
      lastProgress = progress;
    }).catch(() => undefined);
    try {
      await replace(bytes.buffer, pages);
    } catch (error) {
      if (!pages) throw error;
      await replace(bytes.buffer);
    }
    lexicon = pages ? new PagedReadingLexicon(pages) : parsed;
    checked = true;
    return true;
  }
  if (type === "remove") {
    await replace(null);
    lexicon = null;
    checked = true;
    return false;
  }
  await ensure();
  if (type === "status") return !!lexicon;
  if (!lexicon) return null;
  const query = (dictionary: ReadingLexicon | PagedReadingLexicon) =>
    type === "longest" ? dictionary.longest(value) : dictionary.lookup(value);
  try {
    return await query(lexicon);
  } catch (error) {
    if (!(lexicon instanceof PagedReadingLexicon)) throw error;
    await loadOriginal();
    return lexicon ? query(lexicon) : null;
  }
}
// Serialize install/remove/lookups so a cancelled or replaced pack cannot race
// a query.
let queue = Promise.resolve();
self.onmessage = (
  event: MessageEvent<{ id: number; type: string; value: string }>,
) => {
  const { id, type, value } = event.data;
  queue = queue
    .catch(() => {})
    .then(async () => {
      try {
        self.postMessage({ id, result: await handle(type, value, id) });
      } catch (error) {
        self.postMessage({
          id,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    });
};
