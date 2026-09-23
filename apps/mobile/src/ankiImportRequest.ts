import type { AnkiCollectionSource } from "./ankiCollectionFile";
interface ImportRequest {
  id: string;
  token: string;
  resolve: (source: AnkiCollectionSource) => void;
  reject: (error: Error) => void;
}
let pending: ImportRequest | null = null;
const listeners = new Set<() => void>();
const publish = () => {
  for (const listener of listeners) listener();
};
export const getAnkiImportRequest = () => pending;
export function subscribeAnkiImport(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
export function requestAnkiCollection(
  token: string,
): Promise<AnkiCollectionSource> {
  if (pending) return Promise.reject(Error("An Anki import is already open"));
  return new Promise((resolve, reject) => {
    pending = { id: crypto.randomUUID(), token, resolve, reject };
    publish();
  });
}
export function finishAnkiImport(id: string, source: AnkiCollectionSource) {
  if (pending?.id !== id) throw Error("Anki import expired. Refresh again.");
  const request = pending;
  pending = null;
  publish();
  request.resolve(source);
}
export function cancelAnkiImport(id?: string) {
  if (!pending || (id && id !== pending.id)) return;
  const request = pending;
  pending = null;
  publish();
  request.reject(
    Error("Anki import cancelled. Your synced evidence is unchanged."),
  );
}
