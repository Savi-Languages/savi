import type { MediaIdentity } from "./mediaIdentity";
import type { TargetResponse } from "./targets";

const PREFIX = "savi.target-words.v1";

export interface CachedTargetWords {
  savedAtMs: number;
  response: TargetResponse;
}

function storage(): Storage | undefined {
  try {
    return localStorage;
  } catch {
    return undefined;
  }
}

/**
 * Account-scoped: a second Savi account on a shared device never sees this
 * list.
 */
export function targetWordsCacheKey(
  account: string,
  identity: MediaIdentity,
  lang: string,
): string {
  return [
    PREFIX,
    encodeURIComponent(account),
    encodeURIComponent(lang),
    identity.mediaType,
    identity.tmdbId,
    identity.season,
    identity.episode,
  ].join(":");
}

export function readTargetWordsCache(
  account: string,
  identity: MediaIdentity,
  lang: string,
  local: Storage | undefined = storage(),
): CachedTargetWords | null {
  try {
    const raw = local?.getItem(targetWordsCacheKey(account, identity, lang));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CachedTargetWords>;
    if (
      typeof parsed.savedAtMs !== "number" ||
      !parsed.response ||
      !Array.isArray(parsed.response.targets) ||
      typeof parsed.response.profileHash !== "string" ||
      typeof parsed.response.deckVersion !== "string"
    ) {
      return null;
    }
    return parsed as CachedTargetWords;
  } catch {
    return null;
  }
}

/**
 * Best-effort local cache. The next request still revalidates profile/deck
 * versions.
 */
export function writeTargetWordsCache(
  account: string,
  identity: MediaIdentity,
  lang: string,
  response: TargetResponse,
  local: Storage | undefined = storage(),
): void {
  try {
    local?.setItem(
      targetWordsCacheKey(account, identity, lang),
      JSON.stringify({ savedAtMs: Date.now(), response }),
    );
  } catch {
    // Storage can be unavailable or full; fresh results remain usable.
  }
}
