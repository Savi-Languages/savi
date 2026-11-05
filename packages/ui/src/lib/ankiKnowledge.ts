import { useSyncExternalStore } from "react";
import { api, daemonApi } from "./instances";

export interface AnkiKnowledgeStatus {
  state: "idle" | "syncing" | "ready" | "unavailable" | "error";
  lastUpdatedMs: number | null;
  entries: number;
  truncated: boolean;
  note: string | null;
}

export interface KnowledgeSnapshot {
  lang: string;
  observedAtMs: number;
  entries: Array<{
    text: string;
    method: string;
    intervalDays: number;
    suspended: boolean;
    reviewed: boolean;
  }>;
  truncated?: boolean;
}

export interface AnkiKnowledgeReader {
  description: string;
  read(lang: string): Promise<KnowledgeSnapshot>;
}
let nativeReader: AnkiKnowledgeReader | null = null;
/**
 * Device access is invoked only by an explicit refresh, never at app startup.
 */
export function configureAnkiKnowledgeReader(
  reader: AnkiKnowledgeReader | null,
): void {
  nativeReader = reader;
}

const FRESH_MS = 6 * 60 * 60 * 1000;
let current: AnkiKnowledgeStatus = {
  state: "idle",
  lastUpdatedMs: null,
  entries: 0,
  truncated: false,
  note: null,
};
let inFlight: Promise<AnkiKnowledgeStatus> | null = null;
let inFlightToken: string | null = null;
let lastLang = "";
let lastCloudToken: string | null = null;
let generation = 0;
const listeners = new Set<() => void>();

function publish(patch: Partial<AnkiKnowledgeStatus>): void {
  current = { ...current, ...patch };
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getAnkiKnowledgeStatus(): AnkiKnowledgeStatus {
  return current;
}

export function useAnkiKnowledgeStatus(): AnkiKnowledgeStatus {
  return useSyncExternalStore(subscribe, getAnkiKnowledgeStatus);
}

export function resetAnkiKnowledgeStatus(): void {
  generation++;
  inFlight = null;
  inFlightToken = null;
  lastLang = "";
  lastCloudToken = null;
  publish({
    state: "idle",
    lastUpdatedMs: null,
    entries: 0,
    truncated: false,
    note: null,
  });
}

function authHeaders(
  token: string | null,
  json = false,
): Record<string, string> {
  return {
    ...(token ? { authorization: `Bearer ${token}` } : {}),
    ...(json ? { "content-type": "application/json" } : {}),
  };
}

async function detail(response: Response): Promise<string> {
  const body = await response.json().catch(() => null);
  return typeof body?.error === "string"
    ? body.error
    : `HTTP ${response.status}`;
}

/** Refresh compact evidence through a configured device reader or AnkiConnect.
 * Native readers may analyze cleaned study text online before reducing it. */
export function refreshAnkiKnowledge(
  lang: string,
  options: { force?: boolean } = {},
): Promise<AnkiKnowledgeStatus> {
  if (lang !== "ja") {
    resetAnkiKnowledgeStatus();
    publish({
      state: "idle",
      lastUpdatedMs: null,
      entries: 0,
      truncated: false,
      note: "Automatic Anki evidence currently supports Japanese only.",
    });
    return Promise.resolve(current);
  }
  if (!api.token) {
    publish({ state: "idle", note: null });
    return Promise.resolve(current);
  }
  const cloudToken = api.token;
  const daemonToken = daemonApi.token;
  const deviceReader = options.force ? nativeReader : null;
  const localAvailable =
    !!deviceReader || (daemonApi.hasBaseUrl && !!daemonToken);
  const cloudBaseUrl = api.baseUrl;
  const daemonBaseUrl = daemonApi.baseUrl;
  if (
    !options.force &&
    lastLang === lang &&
    lastCloudToken === api.token &&
    current.lastUpdatedMs !== null &&
    Date.now() - current.lastUpdatedMs < FRESH_MS
  ) {
    return Promise.resolve(current);
  }
  if (inFlight && inFlightToken === cloudToken) return inFlight;

  const requestGeneration = ++generation;
  publish({ state: "syncing", note: null });
  const task = (async () => {
    try {
      const settings = await api.getSettings("ankiKnowledge");
      if (requestGeneration !== generation || api.token !== cloudToken)
        return current;
      if (
        settings.settings.saviBackgroundReview?.value === true ||
        settings.settings.saviVocabularyBootstrapped?.value === true
      ) {
        publish({
          state: "idle",
          note:
            "Savi owns your vocabulary baseline. Recurring Anki sync is " +
            "disabled.",
        });
        return current;
      }
      if (settings.settings.saviRecordedHistoryComplete?.value !== true) {
        publish({
          state: "idle",
          lastUpdatedMs: null,
          entries: 0,
          truncated: false,
          note:
            "Enable the complete Anki and Savi history baseline to sync " +
            "Anki evidence.",
        });
        return current;
      }
      const previous = await api.fetchRaw(
        `${cloudBaseUrl}/v2/watch-review/knowledge` +
          `?lang=${encodeURIComponent(lang)}`,
        { headers: authHeaders(cloudToken) },
      );
      if (requestGeneration !== generation || api.token !== cloudToken)
        return current;
      let hasSnapshot = false;
      if (previous.ok) {
        const status = (await previous.json()) as {
          available?: boolean;
          observedAtMs?: number;
          entries?: number;
        };
        if (requestGeneration !== generation || api.token !== cloudToken)
          return current;
        if (
          status.available === true &&
          Number.isFinite(status.observedAtMs) &&
          Number.isSafeInteger(status.entries) &&
          status.entries! >= 0
        ) {
          hasSnapshot = true;
          publish({
            lastUpdatedMs: status.observedAtMs!,
            entries: status.entries!,
            truncated: false,
          });
        }
      }
      if (!localAvailable) {
        if (!previous.ok) throw new Error(await detail(previous));
        lastLang = lang;
        lastCloudToken = cloudToken;
        publish({
          state: hasSnapshot ? "ready" : "unavailable",
          ...(hasSnapshot ? {} : { lastUpdatedMs: null, entries: 0 }),
          note: nativeReader
            ? (hasSnapshot ? "Using your synced Anki evidence. " : "") +
              nativeReader.description
            : hasSnapshot
              ? "Using your synced Anki evidence. Refresh it from Anki on " +
                "your computer."
              : "Open Anki and Savi on your computer to sync study evidence.",
        });
        return current;
      }
      let snapshot: KnowledgeSnapshot;
      if (deviceReader) {
        snapshot = await deviceReader.read(lang);
      } else {
        const local = await daemonApi.fetchRaw(
          `${daemonBaseUrl}/v2/anki/knowledge?lang=${encodeURIComponent(lang)}`,
          { headers: authHeaders(daemonToken) },
        );
        if (requestGeneration !== generation || api.token !== cloudToken)
          return current;
        if (!local.ok) {
          const message = await detail(local);
          const unavailable = local.status === 502 || local.status === 0;
          publish({
            state: unavailable ? "unavailable" : "error",
            note: unavailable
              ? "Open Anki to refresh your study evidence."
              : message,
          });
          return current;
        }
        snapshot = (await local.json()) as KnowledgeSnapshot;
      }
      if (requestGeneration !== generation || api.token !== cloudToken)
        return current;
      if (snapshot.lang !== lang)
        throw Error("Anki evidence returned the wrong language");
      const cloud = await api.fetchRaw(
        `${cloudBaseUrl}/v2/watch-review/knowledge`,
        {
          method: "PUT",
          headers: authHeaders(cloudToken, true),
          body: JSON.stringify({
            lang: snapshot.lang,
            observedAtMs: snapshot.observedAtMs,
            entries: snapshot.entries,
          }),
        },
      );
      if (requestGeneration !== generation || api.token !== cloudToken)
        return current;
      if (!cloud.ok) throw new Error(await detail(cloud));
      const saved = await cloud.json();
      if (requestGeneration !== generation || api.token !== cloudToken)
        return current;
      if (saved.saved === false) {
        if (saved.reason !== "newer_snapshot_exists")
          throw Error("Anki evidence was not saved");
        const latest = await api.fetchRaw(
          `${cloudBaseUrl}/v2/watch-review/knowledge?lang=` +
            encodeURIComponent(lang),
          { headers: authHeaders(cloudToken) },
        );
        if (!latest.ok) throw Error(await detail(latest));
        const status = await latest.json();
        if (requestGeneration !== generation || api.token !== cloudToken)
          return current;
        if (
          status.available !== true ||
          !Number.isFinite(status.observedAtMs) ||
          !Number.isSafeInteger(status.entries) ||
          status.entries < 0
        )
          throw Error("Could not verify the newer Anki evidence");
        lastLang = lang;
        lastCloudToken = cloudToken;
        publish({
          state: "ready",
          lastUpdatedMs: status.observedAtMs,
          entries: status.entries,
          truncated: false,
          note: "Kept your newer synced Anki evidence.",
        });
        return current;
      }
      lastLang = lang;
      lastCloudToken = cloudToken;
      publish({
        state: "ready",
        lastUpdatedMs: snapshot.observedAtMs,
        entries: snapshot.entries.length,
        truncated: snapshot.truncated === true,
        note: null,
      });
      return current;
    } catch (error) {
      if (requestGeneration === generation && api.token === cloudToken) {
        publish({
          state: "error",
          note: error instanceof Error ? error.message : String(error),
        });
      }
      return current;
    } finally {
      if (requestGeneration === generation && inFlightToken === cloudToken) {
        inFlight = null;
        inFlightToken = null;
      }
    }
  })();
  inFlight = task;
  inFlightToken = cloudToken;
  return task;
}

export function startAnkiKnowledgeSync(lang: string): () => void {
  void refreshAnkiKnowledge(lang);
  const timer = window.setInterval(
    () => void refreshAnkiKnowledge(lang),
    15 * 60 * 1000,
  );
  const onOnline = () =>
    void refreshAnkiKnowledge(lang, { force: !nativeReader });
  window.addEventListener("online", onOnline);
  return () => {
    window.clearInterval(timer);
    window.removeEventListener("online", onOnline);
  };
}
