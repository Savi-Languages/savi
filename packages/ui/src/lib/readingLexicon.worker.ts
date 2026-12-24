import { ReadingLexicon } from "./readingLexicon";
import manifest from "../assets/reading-dictionary/manifest.json";

let lexicon: ReadingLexicon | null = null;
let checked = false;
const key = manifest.sha256;
async function storage(
  value?: ArrayBuffer | null,
): Promise<ArrayBuffer | undefined> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("savi-public-reading-dictionary", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("packs");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return new Promise((resolve, reject) => {
    const tx = db.transaction(
      "packs",
      value === undefined ? "readonly" : "readwrite",
    );
    const store = tx.objectStore("packs");
    if (value) store.clear();
    const request =
      value === undefined
        ? store.get(key)
        : value === null
          ? store.clear()
          : store.put(value, key);
    tx.oncomplete = () => {
      db.close();
      resolve(value === undefined ? request.result : undefined);
    };
    tx.onerror = tx.onabort = () => {
      db.close();
      reject(
        Error("Device storage is unavailable. Free some space and retry."),
      );
    };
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
async function ensure() {
  if (checked) return;
  // A bad or unavailable stored pack must not repeat expensive parsing on every
  // tap.
  checked = true;
  const bytes = await storage();
  if (bytes) lexicon = await parse(bytes);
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
    await storage(bytes.buffer);
    lexicon = parsed;
    checked = true;
    return true;
  }
  if (type === "remove") {
    await storage(null);
    lexicon = null;
    checked = true;
    return false;
  }
  await ensure();
  if (type === "status") return !!lexicon;
  if (!lexicon) return null;
  return type === "longest" ? lexicon.longest(value) : lexicon.lookup(value);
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
