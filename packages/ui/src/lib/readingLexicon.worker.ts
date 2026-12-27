import { storage } from "./readingLexiconStorage";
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
function replace(bytes: ArrayBuffer | null, pages?: ReadingLexiconPages) {
  return storage("readwrite", (store) => {
    store.clear();
    if (bytes) store.put(bytes, key);
    if (pages) store.put(pages, pagesKey);
  });
}
async function parse(bytes: ArrayBuffer, progress?: (n: number) => void) {
  if (bytes.byteLength !== manifest.bytes)
    throw Error("Dictionary download was incomplete. Try again.");
  const digest = [
    ...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
  ]
    .map((n) => n.toString(16).padStart(2, "0"))
    .join("");
  if (digest !== key)
    throw Error("Dictionary verification failed. Try downloading again.");
  progress?.(85);
  const stream = new Blob([bytes])
    .stream()
    .pipeThrough(new DecompressionStream("gzip"));
  const raw = await new Response(stream).arrayBuffer();
  if (raw.byteLength !== manifest.uncompressedBytes)
    throw Error("Dictionary size did not match.");
  progress?.(91);
  const decoded = new TextDecoder().decode(raw);
  progress?.(94);
  return new ReadingLexicon(JSON.parse(decoded));
}
async function loadOriginal() {
  const bytes = await storage<ArrayBuffer>("readonly", (s) => s.get(key));
  lexicon = bytes ? await parse(bytes) : null;
  if (lexicon instanceof ReadingLexicon) preparePages(lexicon);
}
function preparePages(original: ReadingLexicon) {
  // Existing installations can study immediately after decoding. Prepare
  // future cold starts entirely on the device, without another download.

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
  const pages = await storage<ReadingLexiconPages>("readonly", (store) =>
    store.get(pagesKey),
  );
  if (pages) {
    try {
      lexicon = new PagedReadingLexicon(pages);
      checked = true;
      return;
    } catch {
      // Interrupted or older derived indexes can be rebuilt from the original.
    }
  }
  await loadOriginal();
  checked = true;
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
    let lastProgress = 0;
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      if (received + next.value.length > bytes.length) {
        await reader.cancel();
        throw Error("Dictionary download exceeded its expected size.");
      }
      bytes.set(next.value, received);
      received += next.value.length;
      const progress = Math.floor((received / bytes.length) * 80);
      if (progress !== lastProgress) self.postMessage({ id, progress });
      lastProgress = progress;
    }
    if (received !== bytes.length)
      throw Error("Dictionary download was incomplete. Try again.");
    // Install the verified pack first. Building 256 compressed lookup pages
    // can take minutes on phones and must not block the first lookup.
    const parsed = await parse(bytes.buffer, (progress) =>
      self.postMessage({ id, progress }),
    );
    self.postMessage({ id, progress: 99 });
    await replace(bytes.buffer);
    lexicon = parsed;
    preparePages(parsed);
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
