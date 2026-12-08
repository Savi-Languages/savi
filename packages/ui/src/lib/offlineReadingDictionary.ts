import { hasReadingLexicon } from "./readingLexiconStorage";
import packUrl from "../assets/reading-dictionary/jmdict-v1.bin?url";
import manifest from "../assets/reading-dictionary/manifest.json";
import type { DictResponse } from "./types";
import { matchesLanguage } from "./languageTag";

export const readingDictionaryInfo = manifest;
export interface OfflineDictionaryStatus {
  state:
    | "idle"
    | "checking"
    | "missing"
    | "downloading"
    | "cancelled"
    | "ready"
    | "removing"
    | "error";
  progress: number;
  error?: string;
}
let status: OfflineDictionaryStatus = { state: "idle", progress: 0 };
const listeners = new Set<() => void>();
function update(next: OfflineDictionaryStatus) {
  status = next;
  for (const listener of listeners) listener();
}
let worker: Worker | undefined;
let workerReady = false;
let sequence = 0;
// An old worker can finish rejecting requests after the learner has retried.
let revision = 0;
const pending = new Map<
  number,
  {
    resolve: (value: unknown) => void;
    reject: (error: Error) => void;
    progress?: (percent: number) => void;
    timeout?: ReturnType<typeof setTimeout>;
  }
>();
function stop(message: string) {
  worker?.terminate();
  worker = undefined;
  workerReady = false;
  for (const item of pending.values()) {
    clearTimeout(item.timeout);
    item.reject(Error(message));
  }
  pending.clear();
}
async function request<T>(
  type: string,
  value = "",
  progress?: (percent: number) => void,
): Promise<T> {
  if (!worker) {
    const current = new Worker(
      new URL("./readingLexicon.worker.ts", import.meta.url),
      { type: "module" },
    );
    worker = current;
    current.onerror = () => {
      if (worker === current)
        stop(
          "Offline dictionary could not start. You can retry its download in " +
            "Reader settings.",
        );
    };
    current.onmessage = (event) => {
      const { id, result, progress, error } = event.data;
      const item = pending.get(id);
      if (!item) return;
      if (progress !== undefined) {
        item.progress?.(progress);
        return;
      }
      workerReady = true;
      pending.delete(id);
      clearTimeout(item.timeout);
      if (error) item.reject(Error(error));
      else item.resolve(result);
    };
  }
  return new Promise<T>((resolve, reject) => {
    const id = ++sequence;
    const timeout = setTimeout(
      () => {
        pending.delete(id);
        reject(Error("Offline dictionary stopped responding. Try again."));
        if (type === "install" || status.state !== "downloading")
          stop("Offline dictionary stopped responding. Try again.");
      },
      // Older installations may need to decode the original dictionary once
      // before its smaller lookup pages are ready.
      type === "install" ? 600_000 : workerReady ? 10_000 : 90_000,
    );
    pending.set(id, {
      resolve: (value) => resolve(value as T),
      reject,
      progress,
      timeout,
    });
    worker!.postMessage({ id, type, value });
  });
}

const changedKey = "savi-reading-dictionary-change";
function notifyOtherTabs() {
  try {
    localStorage.setItem(changedKey, crypto.randomUUID());
  } catch {
    // The pack is usable even when the browser disallows local storage.
  }
}
if (typeof window !== "undefined") {
  window.addEventListener("storage", (event) => {
    if (
      event.key !== changedKey ||
      status.state === "downloading" ||
      status.state === "removing"
    )
      return;
    ++revision;
    stop("The offline dictionary changed. Reopen this word.");
    void offlineReadingDictionary.available();
  });
}

let checkingPack: Promise<boolean> | undefined;
function installed() {
  return (checkingPack ??= hasReadingLexicon().finally(() => {
    checkingPack = undefined;
  }));
}
async function query(type: "lookup" | "longest", value: string) {
  const busy = () =>
    status.state === "downloading" || status.state === "removing";
  if (busy()) return null;
  if (!worker && !(await installed().catch(() => false))) return null;
  if (busy()) return null;
  return request<DictResponse | null>(type, value);
}

export const offlineReadingDictionary = {
  subscribe: (listener: () => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  status: () => status,
  available: async () => {
    if (status.state === "downloading" || status.state === "removing")
      return false;
    const operation = ++revision;
    update({ state: "checking", progress: 0 });
    try {
      const ready = await installed();
      if (operation === revision)
        update({
          state: ready ? "ready" : "missing",
          progress: ready ? 100 : 0,
        });
      return ready;
    } catch (error) {
      if (operation === revision)
        update({ state: "error", progress: 0, error: String(error) });
      return false;
    }
  },
  install: async () => {
    if (status.state === "downloading" || status.state === "removing") return;
    const operation = ++revision;
    update({ state: "downloading", progress: 0 });
    try {
      if (
        typeof Worker === "undefined" ||
        typeof DecompressionStream === "undefined" ||
        !globalThis.crypto?.subtle
      )
        throw Error(
          "Offline dictionary needs a current browser and a secure " +
            "connection (HTTPS or localhost).",
        );
      await request<boolean>(
        "install",
        new URL(packUrl, document.baseURI).href,
        (progress) => update({ state: "downloading", progress }),
      );
      if (operation === revision) {
        update({ state: "ready", progress: 100 });
        notifyOtherTabs();
      }
    } catch (error) {
      if (operation !== revision) return;
      update({
        state: "error",
        progress: 0,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  },
  remove: async () => {
    if (status.state === "downloading" || status.state === "removing") return;
    ++revision;
    update({ state: "removing", progress: 0 });
    try {
      await request<boolean>("remove");
      stop("Offline dictionary removed.");
      update({ state: "missing", progress: 0 });
      notifyOtherTabs();
    } catch (error) {
      update({ state: "error", progress: 0, error: String(error) });
    }
  },
  cancel: () => {
    ++revision;
    stop("Dictionary download cancelled.");
    if (status.state === "downloading")
      update({ state: "cancelled", progress: 0 });
  },
  lookup: (lang: string, term: string) =>
    matchesLanguage(lang, "ja") ? query("lookup", term) : Promise.resolve(null),
  longest: (text: string) => query("longest", text),
};
