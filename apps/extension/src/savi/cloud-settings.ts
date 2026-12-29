// Account-roaming settings the extension reads from the savi cloud. The
// learner's `targetLanguage` (which streaming subtitle track to auto-load,
// SV-8) lives on the generic key-value store (`GET /v2/settings`,
// `PUT /v2/settings/{key}`, LWW). The OpenSubtitles key moved to savi's typed
// `api_keys` rows in SV-30 (multiple keys, quota rotation, entered in SAVI
// settings — this extension no longer offers an input for it); the fallback
// fetch still works by pulling the first usable key from
// `GET /v2/api-keys?provider=opensubtitles` into the same local cache. The
// daemon is credential-free and does no cloud I/O, so — like the account
// session itself — the extension talks to the cloud directly with the account
// JWT (src/savi/account.ts).
//
// The cloud is the source of truth; we mirror both values into
// `browser.storage.local` so the content script (target-language auto-select)
// and the background (OpenSubtitles fetch) can read them synchronously and they
// survive offline / signed-out. Cloud reads/writes MUST run from a context with
// host permission for the cloud origin (background or the options/popup pages),
// never a streaming-site content script — that would hit CORS.

import { currentAccessToken } from './account';
import { mutedSites, replaceMutedSites, resetMutedSitesMemo } from './muted-sites';

export interface SaviRoamingSettings {
    /** BCP-47 tag/subtag of the language being learned, e.g. `es`, `ja`, `es-419`. */
    readonly targetLanguage: string;
    /** BCP-47 tag/subtag for the SECOND subtitle line — the language the learner
     *  already reads, shown under the target line. Empty means no second line,
     *  while an empty `targetLanguage` lets subtitle auto-load use the video's
     *  audio language when available. */
    readonly nativeLanguage: string;
    /** The first usable opensubtitles.com key from savi's api_keys rows —
     *  CACHE ONLY; managed in savi Settings, never written from here. */
    readonly openSubtitlesApiKey: string;
    /** Sites savi has been switched off for — the blacklist behind the in-page
     *  "Don't use Savi on this site" button, roamed so the decision follows the
     *  account rather than the browser profile it was made in. */
    readonly mutedSites: readonly string[];
}

// The blacklist crosses the wire as ONE newline-joined string, which is not a
// stylistic choice: the settings store decomposes a value into typed scalar
// leaves and REJECTS arrays outright, and an object keyed by hostname is worse
// — `flatten` builds dotted paths, so `youtube.com` would be stored as, and
// read back as, a nested `{youtube: {com: …}}`. A hostname can contain neither
// a newline nor whitespace, so joining on one is lossless.
const SITE_SEPARATOR = '\n';

const parseSiteList = (value: unknown): string[] =>
    typeof value === 'string'
        ? value
              .split(SITE_SEPARATOR)
              .map((site) => site.trim())
              .filter((site) => site.length > 0)
        : [];

export const DEFAULT_ROAMING_SETTINGS: SaviRoamingSettings = {
    targetLanguage: '',
    nativeLanguage: '',
    openSubtitlesApiKey: '',
    mutedSites: [],
};

// browser.storage.local key holding the cached copy.
export const ROAMING_CACHE_KEY = 'saviRoamingSettings';
export const TARGET_LANGUAGE_SYNC_KEY = 'saviTargetLanguageSynced';

// Cloud KV keys — each must satisfy the cloud's valid_setting_key (alphanumeric
// + . _ -). Only values the extension WRITES live here; the OpenSubtitles key
// is read-only from the api_keys endpoint.
const CLOUD_KEY = {
    targetLanguage: 'targetLanguage',
    nativeLanguage: 'nativeLanguage',
    mutedSites: 'mutedSites',
} as const;

/** Roaming values this extension may write. The OpenSubtitles key is
 *  deliberately absent — it is entered and managed in savi Settings. */
export type WritableRoamingKey = keyof typeof CLOUD_KEY;

/** What a given roaming key's value looks like on this side of the wire. */
export type RoamingValue<K extends WritableRoamingKey> = K extends 'mutedSites' ? readonly string[] : string;

const normalizeBaseUrl = (baseUrl: string) => baseUrl.trim().replace(/\/+$/, '');

const normalize = (value: unknown): SaviRoamingSettings => {
    const v = (value ?? {}) as Partial<SaviRoamingSettings>;
    return {
        targetLanguage: typeof v.targetLanguage === 'string' ? v.targetLanguage : '',
        nativeLanguage: typeof v.nativeLanguage === 'string' ? v.nativeLanguage : '',
        openSubtitlesApiKey: typeof v.openSubtitlesApiKey === 'string' ? v.openSubtitlesApiKey : '',
        mutedSites: Array.isArray(v.mutedSites)
            ? v.mutedSites.filter((site): site is string => typeof site === 'string')
            : [],
    };
};

/** The locally-cached roaming settings — works offline and signed out. Safe to
 *  call from any context that has `browser.storage.local` (background, content
 *  script, options/popup). */
export const getCachedRoamingSettings = async (): Promise<SaviRoamingSettings> => {
    try {
        const result = await browser.storage.local.get(ROAMING_CACHE_KEY);
        return normalize(result?.[ROAMING_CACHE_KEY]);
    } catch (e) {
        return { ...DEFAULT_ROAMING_SETTINGS };
    }
};

const setCache = (settings: SaviRoamingSettings): Promise<void> =>
    browser.storage.local.set({ [ROAMING_CACHE_KEY]: settings });

// `undefined` return = signed out (no token) — the caller keeps the cache.
const cloudFetch = async (cloudUrl: string, path: string, init: RequestInit): Promise<Response | undefined> => {
    const token = await currentAccessToken();

    if (!token) {
        return undefined;
    }

    return await fetch(`${normalizeBaseUrl(cloudUrl)}${path}`, {
        ...init,
        headers: {
            ...(init.headers ?? {}),
            Authorization: `Bearer ${token}`,
            Accept: 'application/json',
        },
    });
};

/** The first usable OpenSubtitles key from savi's api_keys rows: skips keys
 *  parked by quota exhaustion, falls back to the first key, then to
 *  `undefined` (no rows / request failed — caller keeps the cache). */
const fetchOpenSubtitlesKey = async (cloudUrl: string): Promise<string | undefined> => {
    const response = await cloudFetch(cloudUrl, '/v2/api-keys?provider=opensubtitles', { method: 'GET' });

    if (!response || !response.ok) {
        return undefined;
    }

    const body = await response.json();

    if (!Array.isArray(body?.keys)) {
        // Not the api-keys shape — treat as a failed read, keep the cache.
        return undefined;
    }

    const keys = body.keys as { key?: unknown; exhaustedUntilMs?: unknown }[];
    const usable = keys.find(
        (k) => typeof k.key === 'string' && (typeof k.exhaustedUntilMs !== 'number' || k.exhaustedUntilMs <= Date.now())
    );
    const chosen = usable ?? keys.find((k) => typeof k.key === 'string');
    // An empty list is authoritative — the account holds no keys (they are
    // managed in savi Settings), so the cache clears rather than lingering.
    return typeof chosen?.key === 'string' ? chosen.key : '';
};

/** Pull both roaming values from the cloud into the local cache (call on sign-in
 *  and when a settings UI mounts). A signed-out or unreachable cloud leaves the
 *  cache untouched — same code path as offline. */
export const loadRoamingSettings = async (cloudUrl: string): Promise<SaviRoamingSettings> => {
    try {
        const response = await cloudFetch(cloudUrl, '/v2/settings', { method: 'GET' });

        if (!response || !response.ok) {
            return await getCachedRoamingSettings();
        }

        const body = await response.json();
        const rows = (body?.settings ?? {}) as Record<string, { value?: unknown } | undefined>;
        // The OpenSubtitles key rides the same refresh from its own endpoint;
        // `undefined` (failed/absent) keeps whatever the cache had.
        const openSubtitlesApiKey = await fetchOpenSubtitlesKey(cloudUrl).catch(() => undefined);
        // Merge: take the cloud's value for a key only when the cloud has a row
        // for it, so a value set locally (e.g. while signed out) is not clobbered
        // by an absent cloud key before its own write-through lands.
        const current = await getCachedRoamingSettings();
        // The blacklist's "keep what's local" fallback must come from the store
        // that actually HOLDS it. `getCachedRoamingSettings` reads the roaming
        // cache, whose `mutedSites` is empty for every user who predates this
        // field — seeding from it made the mirror below write [] over a real
        // list, silently un-muting every blacklisted site the first time
        // settings opened or a video auto-loaded. Drop the memo first: another
        // context (the content-script mute) may have written since this one
        // last read.
        resetMutedSitesMemo();
        const currentSites = await mutedSites();
        const merged = normalize({
            targetLanguage: rows[CLOUD_KEY.targetLanguage]
                ? rows[CLOUD_KEY.targetLanguage]?.value
                : current.targetLanguage,
            nativeLanguage: rows[CLOUD_KEY.nativeLanguage]
                ? rows[CLOUD_KEY.nativeLanguage]?.value
                : current.nativeLanguage,
            openSubtitlesApiKey: openSubtitlesApiKey ?? current.openSubtitlesApiKey,
            // Presence, not truthiness: an EMPTY string is a real value someone
            // wrote (the last site removed on another device) and must clear
            // this device's list, while an ABSENT key means the account has
            // never had one and the local list is all there is.
            mutedSites: rows[CLOUD_KEY.mutedSites] ? parseSiteList(rows[CLOUD_KEY.mutedSites]?.value) : currentSites,
        });
        await setCache(merged);
        // Mirror into the list the CONTENT SCRIPTS read. They cannot reach the
        // cloud, and the language gate consults `muted-sites.ts` directly, so
        // without this a blacklist entry made on another device would sit in
        // the roaming cache and never actually switch savi off anywhere.
        await replaceMutedSites([...merged.mutedSites]);
        return merged;
    } catch (e) {
        return await getCachedRoamingSettings();
    }
};

/** Update one roaming value: cache immediately (optimistic, so it works even
 *  offline), then write through to the cloud (LWW). Throws AFTER the cache is
 *  updated if the write could not be persisted to the account — the caller
 *  surfaces that while the value already works on this device. */
export const putRoamingSetting = async <K extends WritableRoamingKey>(
    cloudUrl: string,
    key: K,
    value: RoamingValue<K>
): Promise<SaviRoamingSettings> => {
    const next: SaviRoamingSettings = { ...(await getCachedRoamingSettings()), [key]: value };
    await setCache(next);

    // Arrays are not storable (see SITE_SEPARATOR) — join on the way out.
    const wire = Array.isArray(value) ? value.join(SITE_SEPARATOR) : (value as string);
    const response = await cloudFetch(cloudUrl, `/v2/settings/${CLOUD_KEY[key]}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ value: wire, updatedAtMs: Date.now() }),
    });

    if (response === undefined) {
        throw new Error('Sign in to your savi account to save this across your devices.');
    }

    if (!response.ok) {
        throw new Error(`savi cloud: failed to save setting (${response.status})`);
    }

    // The optimistic cache event can reach another window before the PUT.
    // Invalidate its report without copying a language across accounts.
    if (key === 'targetLanguage') {
        try {
            await browser.storage.local.set({ [TARGET_LANGUAGE_SYNC_KEY]: crypto.randomUUID() });
        } catch {
            console.warn('savi: language saved but open reports could not be notified');
        }
    }

    return next;
};
