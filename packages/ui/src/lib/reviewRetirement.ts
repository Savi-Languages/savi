import { api } from "./instances";
import { ApiError } from "./api";
import { watchReviewRequest } from "./watchReview";
import type { LibraryEpisode } from "./driveLibrary";

const prefix = "savi.review-retirement:";
// Metadata only. Each record belongs to a cloud backend, issuer, account and
// source. Keep the completed tombstone too: local preparation must not revive
// it.
function owner(token: string): string | null {
  try {
    const claims = JSON.parse(
      atob(token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")),
    );
    if (typeof claims.iss !== "string" || typeof claims.sub !== "string")
      return null;
    return JSON.stringify([api.baseUrl, claims.iss, claims.sub]);
  } catch {
    return null;
  }
}
function retirementKey(scope: string, episodeId: string): string {
  return prefix + JSON.stringify([scope, episodeId]);
}
export function isVocabularyRetired(token: string, episodeId: string): boolean {
  const scope = owner(token);
  if (!scope) return true;
  try {
    return localStorage.getItem(retirementKey(scope, episodeId)) !== null;
  } catch {
    return true;
  } // Unknown durable state must never upload a deleted source.
}

/** Persist the fence before local deletion. Cloud unavailability does not own
 * the local library; its pending tombstone is retried on startup/reconnect. */
export async function retireEpisodeVocabulary(
  episode: Pick<LibraryEpisode, "id" | "captureId" | "lang">,
): Promise<void> {
  if (episode.lang?.split(/[-_]/)[0] !== "ja" || !api.token) return;
  const scope = owner(api.token);
  if (!scope)
    throw new Error("Sign in again before deleting vocabulary context");
  const key = retirementKey(scope, episode.captureId ?? episode.id);
  try {
    localStorage.setItem(key, "pending");
  } catch {
    throw new Error(
      "Could not save the pending deletion. Media has not been removed.",
    );
  }
  // Start immediately, without making offline deletion wait for network
  // timeouts.
  void drainVocabularyRetirements().catch(() => {});
}

const draining = new Map<string, Promise<void>>();
export function drainVocabularyRetirements(
  retryUnsupported = false,
): Promise<void> {
  const token = api.token;
  const scope = token && owner(token);
  if (!token || !scope) return Promise.resolve();
  const existing = draining.get(scope);
  if (existing) return existing;
  const sameAccount = () => api.token === token && owner(token) === scope;
  const work = (async () => {
    const attempted = new Set<string>();
    const failures: unknown[] = [];
    while (sameAccount()) {
      const keys: string[] = [];
      for (let index = 0; index < localStorage.length; index++) {
        const key = localStorage.key(index);
        const status = key && localStorage.getItem(key);
        if (
          key?.startsWith(prefix) &&
          (status === "pending" ||
            (retryUnsupported && status === "unsupported")) &&
          !attempted.has(key)
        )
          keys.push(key);
      }
      if (!keys.length) {
        if (failures.length) throw failures[0];
        return;
      }
      for (const key of keys) {
        attempted.add(key);
        try {
          const [recordOwner, episodeId] = JSON.parse(key.slice(prefix.length));
          if (recordOwner !== scope || typeof episodeId !== "string") continue;
          if (!sameAccount()) return;
          const sourceId = `captured:${episodeId}`;
          const current = await watchReviewRequest<{
            revision: number;
            deleted?: boolean;
          } | null>(`/content?sourceId=${encodeURIComponent(sourceId)}`);
          if (!sameAccount()) return;
          if (!current?.deleted) {
            const receipt = await watchReviewRequest<{
              sourceId: string;
              revision: number;
              deleted: boolean;
            }>("/content", "PUT", {
              sourceId,
              episodeId,
              expectedRevision: current?.revision ?? 0,
              analysisIds: [],
              deleted: true,
            });
            if (!sameAccount()) return;
            if (
              receipt.sourceId !== sourceId ||
              receipt.deleted !== true ||
              !Number.isSafeInteger(receipt.revision) ||
              receipt.revision < 1
            ) {
              throw new Error(
                "Vocabulary deletion is waiting for acknowledgment",
              );
            }
          }
          localStorage.setItem(key, "complete");
          const cursor =
            "savi.review-content:" +
            JSON.stringify([...JSON.parse(scope), sourceId]);
          localStorage.removeItem(cursor + ":receipt");
          localStorage.removeItem(cursor + ":metadata");
        } catch (error) {
          // An older deployed backend may not implement this PR's content API.
          // Preserve the fence, but retry 404s only at startup/account entry.
          if (error instanceof ApiError && error.status === 404)
            localStorage.setItem(key, "unsupported");
          failures.push(error);
        }
      }
    }
  })();
  draining.set(scope, work);
  void work
    .finally(() => {
      if (draining.get(scope) === work) draining.delete(scope);
    })
    .catch(() => {});
  return work;
}
