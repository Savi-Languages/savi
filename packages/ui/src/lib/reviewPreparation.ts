import { ApiError } from "./api";
import { api } from "./instances";
import { watchReviewRequest } from "./watchReview";
import { isVocabularyRetired } from "./reviewRetirement";
export {
  retireEpisodeVocabulary,
  drainVocabularyRetirements,
} from "./reviewRetirement";
import type { LibraryEpisode } from "./driveLibrary";
import type { Sidecar } from "./types";
// Metadata only: never persist a JWT or subtitle text in the revision cursor.
const revisions = new Map<string, number>();
function revisionKey(token: string, sourceId: string): string | null {
  try {
    const claims = JSON.parse(
      atob(token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")),
    );
    if (typeof claims.iss !== "string" || typeof claims.sub !== "string")
      return null;
    const parts = [api.baseUrl, claims.iss, claims.sub, sourceId];
    return `savi.review-content:${JSON.stringify(parts)}`;
  } catch {
    return null;
  }
}
function readRevision(key: string): number {
  const memory = revisions.get(key) ?? 0;
  try {
    const n = Number(localStorage.getItem(key));
    if (Number.isSafeInteger(n) && n > memory) return n;
  } catch {
    /*
     * Memory fallback retains safety; a later restart may require source
     * reconciliation.
     */
  }
  return memory;
}
function saveRevision(key: string, revision: number) {
  revisions.set(key, Math.max(revision, revisions.get(key) ?? 0));
  try {
    localStorage.setItem(key, String(revision));
  } catch {
    /* The server still rejects stale replacement. */
  }
}
function preparationAllowed(
  settings: Record<string, { value: unknown } | undefined>,
): boolean {
  const consent = settings.transcriptSync?.value;
  return (
    settings.saviBackgroundReview?.value === true &&
    typeof consent === "object" &&
    consent !== null &&
    "enabled" in consent &&
    consent.enabled === true
  );
}
/**
 * Reading/capture continues independently. The server deduplicates durable
 * jobs.
 */
async function prepare(
  episode: Pick<LibraryEpisode, "id" | "captureId" | "lang" | "title" | "show">,
  sidecar: Sidecar,
): Promise<boolean> {
  if (episode.lang?.split(/[-_]/)[0] !== "ja") return true;
  if (!api.token) return false;
  const token = api.token;
  const episodeId = episode.captureId ?? episode.id;
  const sourceId = `captured:${episodeId}`;
  const key = revisionKey(token, sourceId);
  if (!key) return false;
  if (isVocabularyRetired(token, episodeId)) return false;
  const expectedRevision = readRevision(key);
  const { settings } = await api.getSettings();
  if (api.token !== token) return false;
  if (!preparationAllowed(settings)) return true;
  // Only transmit the user's captured transcript, never ambient audio or
  // metadata to analytics. No admission occurs until an explicit hover for the
  // same line.
  const lines = preparationLines(episode, sidecar);
  if (!lines.length || lines.length !== sidecar.lines.length)
    throw new Error(
      "This transcript has incomplete source timing. Existing reviews were " +
        "kept; no partial snapshot was uploaded.",
    );
  const signature = await contentSignature(lines);
  const receiptKey = key + ":receipt";
  try {
    if (signature && localStorage.getItem(receiptKey) === signature)
      return true;
  } catch {
    /* No persistent storage. */
  }
  const analysisIds: string[] = [];
  for (let offset = 0; offset < lines.length; offset += 100) {
    const { settings: latestSettings } = await api.getSettings();
    if (
      api.token !== token ||
      !preparationAllowed(latestSettings) ||
      isVocabularyRetired(token, episodeId)
    )
      return false;
    const receipt = await watchReviewRequest<{
      analysisIds: string[];
      contentVersioning?: number;
      status?: string;
    }>("/prepare", "POST", {
      staged: true,
      lines: lines.slice(offset, offset + 100),
    });
    if (
      receipt.contentVersioning !== 1 ||
      receipt.status !== "staged" ||
      !Array.isArray(receipt.analysisIds) ||
      receipt.analysisIds.length !== Math.min(100, lines.length - offset)
    )
      throw new Error("Vocabulary preparation was not acknowledged");
    analysisIds.push(...receipt.analysisIds);
  }
  if (api.token !== token || isVocabularyRetired(token, episodeId))
    return false;
  const ids = [...new Set(analysisIds)].sort();
  type Manifest = {
    sourceId: string;
    revision: number;
    analysisIds: string[];
    deleted?: boolean;
  };
  const commit = (revision: number) =>
    watchReviewRequest<Manifest>("/content", "PUT", {
      sourceId,
      episodeId,
      expectedRevision: revision,
      analysisIds: ids,
    });
  let manifest: Manifest;
  try {
    manifest = await commit(expectedRevision);
  } catch (error) {
    if (!(error instanceof ApiError) || error.status !== 409) throw error;
    if (api.token !== token || isVocabularyRetired(token, episodeId))
      return false;
    const current = await watchReviewRequest<Manifest | null>(
      `/content?sourceId=${encodeURIComponent(sourceId)}`,
    );
    if (api.token !== token || isVocabularyRetired(token, episodeId))
      return false;
    if (
      !current ||
      current.deleted ||
      current.analysisIds.length !== ids.length ||
      !current.analysisIds.every((id) => ids.includes(id))
    )
      throw new Error(
        "This transcript conflicts with a newer or deleted source. Your " +
          "saved reviews were kept; choose which recording to use before " +
          "replacing it.",
      );
    manifest = await commit(current.revision);
  }
  if (api.token !== token) return false;
  if (
    manifest.sourceId !== sourceId ||
    !Number.isSafeInteger(manifest.revision) ||
    manifest.revision < 1 ||
    !Array.isArray(manifest.analysisIds) ||
    manifest.analysisIds.length !== ids.length ||
    manifest.analysisIds.some((id) => !ids.includes(id))
  )
    throw new Error("Vocabulary source snapshot was not acknowledged");
  saveRevision(key, manifest.revision);
  try {
    if (signature) localStorage.setItem(receiptKey, signature);
  } catch {
    /* Receipt may be retried safely after restart. */
  }
  return true;
}

// Use raw adjacent source cues, including invalid-timing neighbors, exactly as
// native preparation does. Filtering first would produce different job
// identities.
export function preparationLines(
  episode: Pick<LibraryEpisode, "id" | "captureId" | "lang" | "title" | "show">,
  sidecar: Sidecar,
) {
  const bytes = (text: string) => new TextEncoder().encode(text).length;
  return sidecar.lines.flatMap((l, index) => {
    const start = l.sourceStartMs;
    const duration = l.endMs - l.startMs;
    if (
      !Number.isSafeInteger(start) ||
      (start ?? -1) < 0 ||
      !Number.isSafeInteger(duration) ||
      duration <= 0 ||
      duration > 120000 ||
      !l.text.trim() ||
      bytes(l.text) > 4000
    )
      return [];
    return [
      {
        lang: "ja",
        episodeId: episode.captureId ?? episode.id,
        show: episode.show ?? "",
        episodeTitle: episode.title,
        lineStartMs: start,
        lineEndMs: start! + duration,
        lineText: l.text,
        context: sidecar.lines
          .slice(Math.max(0, index - 2), index)
          .map((l) => l.text)
          .filter((t) => bytes(t) <= 4000),
        kind: "hover",
        focus: "",
        meaning: "",
        reason: "",
        dwellMs: 0,
      },
    ];
  });
}
async function contentSignature(lines: unknown): Promise<string | null> {
  try {
    const bytes = await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(JSON.stringify(lines)),
    );
    return Array.from(new Uint8Array(bytes), (v) =>
      v.toString(16).padStart(2, "0"),
    ).join("");
  } catch {
    return null;
  }
}
const inFlight = new Map<string, Promise<boolean>>();
export async function prepareEpisodeVocabulary(
  episode: Pick<LibraryEpisode, "id" | "captureId" | "lang" | "title" | "show">,
  sidecar: Sidecar,
): Promise<boolean> {
  const key = JSON.stringify([
    api.baseUrl,
    api.token,
    episode.captureId ?? episode.id,
    sidecar.lines,
  ]);
  const pending = inFlight.get(key);
  if (pending) return pending;
  const work = prepare(episode, sidecar);
  inFlight.set(key, work);
  try {
    return await work;
  } finally {
    if (inFlight.get(key) === work) inFlight.delete(key);
  }
}

/** Drive-only recordings are discovered from the existing metadata listing.
 * Never download every transcript on every Review mount. Desktop-local sources
 * are handled by the durable native reconciler. No independent listing timer.
 */
const libraryWork = new Map<string, Promise<void>>();
const retryAfter = new Map<string, number>();
export function prepareLibraryVocabulary(
  episodes: LibraryEpisode[],
): Promise<void> {
  const token = api.token;
  if (!token) return Promise.resolve();
  const base = api.baseUrl;
  const owner = JSON.stringify([base, token]);
  const current = () => api.token === token && api.baseUrl === base;
  const previous = libraryWork.get(owner);
  const work = (async () => {
    if (previous) await previous.catch(() => {});
    if (!current()) return;
    const { settings } = await api.getSettings();
    if (!current() || !preparationAllowed(settings)) return;
    for (const episode of episodes) {
      if (!current()) return;
      if (
        episode.source === "daemon" ||
        episode.lang?.split(/[-_]/)[0] !== "ja"
      )
        continue;
      const key = revisionKey(
        token,
        "captured:" + (episode.captureId ?? episode.id),
      );
      if (!key) continue;
      const metadata = JSON.stringify([
        episode.id,
        episode.drive?.sidecarFileId,
        episode.drive?.sidecarRevision,
        episode.lineCount,
      ]);
      try {
        if (localStorage.getItem(key + ":metadata") === metadata) continue;
      } catch {
        /* no storage */
      }
      const retryKey = JSON.stringify([key, metadata]);
      if ((retryAfter.get(retryKey) ?? 0) > Date.now()) continue;
      try {
        const { resolveSidecar } = await import("./audioSource");
        if (!current()) return;
        const sidecar = await resolveSidecar(episode);
        if (!current()) return;
        if (await prepareEpisodeVocabulary(episode, sidecar)) {
          if (!current()) return;
          try {
            localStorage.setItem(key + ":metadata", metadata);
          } catch {
            /* next listing may safely retry */
          }
          retryAfter.delete(retryKey);
        }
      } catch {
        retryAfter.set(retryKey, Date.now() + 5 * 60_000);
        if (typeof window !== "undefined")
          window.dispatchEvent(new Event("savi:review-preparation-pending"));
      }
    }
  })();
  libraryWork.set(owner, work);
  void work
    .finally(() => {
      if (libraryWork.get(owner) === work) libraryWork.delete(owner);
    })
    .catch(() => {});
  return work;
}
