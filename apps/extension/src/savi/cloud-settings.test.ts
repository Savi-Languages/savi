import {
    DEFAULT_ROAMING_SETTINGS,
    getCachedRoamingSettings,
    loadRoamingSettings,
    putRoamingSetting,
    ROAMING_CACHE_KEY,
    TARGET_LANGUAGE_SYNC_KEY,
} from './cloud-settings';
import { currentAccessToken } from './account';
import { muteSite, mutedSites, resetMutedSitesMemo } from './muted-sites';

jest.mock('./account', () => ({ currentAccessToken: jest.fn() }));

const tokenMock = currentAccessToken as jest.Mock;

// In-memory browser.storage.local + fetch fake, following account.test.ts.
// Since SV-30 a refresh makes TWO reads: /v2/settings (targetLanguage KV) and
// /v2/api-keys?provider=opensubtitles (the key rows managed in savi Settings).
describe('savi roaming cloud settings', () => {
    let store: Record<string, unknown>;
    let fetchMock: jest.Mock;

    const okJson = (body: unknown) => ({ ok: true, status: 200, json: async () => body });

    /** Dispatch the fake fetch by path: settings body vs api-keys body. */
    const mockCloud = (settingsBody: unknown, apiKeysBody: unknown) => {
        fetchMock.mockImplementation(async (url: string) =>
            url.includes('/v2/api-keys') ? apiKeysBody : settingsBody
        );
    };

    beforeEach(() => {
        store = {};
        fetchMock = jest.fn();
        (globalThis as any).fetch = fetchMock;
        (globalThis as any).browser = {
            storage: {
                local: {
                    get: async (key: string) => (key in store ? { [key]: store[key] } : {}),
                    set: async (items: Record<string, unknown>) => {
                        Object.assign(store, items);
                    },
                },
            },
        };
        tokenMock.mockReset();
        tokenMock.mockResolvedValue('jwt-1');
    });

    it('loads the muted-site blacklist from the KV store', async () => {
        // The list has to be ONE scalar string: the settings store decomposes
        // a value into typed scalar leaves and rejects arrays outright, and an
        // object keyed by hostname would flatten on the dots — `youtube.com`
        // would come back as a nested `{youtube: {com: …}}`.
        mockCloud(
            okJson({
                settings: {
                    mutedSites: { value: 'youtube.com\nfile://', version: 1, updatedAtMs: 1 },
                },
            }),
            okJson({ keys: [] })
        );

        const loaded = await loadRoamingSettings('https://cloud.example');

        expect(loaded.mutedSites).toEqual(['youtube.com', 'file://']);
    });

    it('treats an absent cloud blacklist as unknown, not as empty', async () => {
        // Otherwise the first refresh on a fresh account would wipe a list the
        // user built on this device before signing in.
        //
        // The seed goes into the REAL store (muted-sites.ts), not the roaming
        // cache. Seeding the roaming cache is what the first version of this
        // test did, and it is why the wipe shipped: it asserted the fallback
        // came from the same wrong place the code read it from, so it passed
        // while the actual list was being destroyed.
        resetMutedSitesMemo();
        await muteSite('kept.com');
        mockCloud(okJson({ settings: {} }), okJson({ keys: [] }));

        expect((await loadRoamingSettings('https://cloud.example')).mutedSites).toEqual(['kept.com']);
    });

    it('reads an EMPTY cloud blacklist as authoritative', async () => {
        // An empty string is a real value someone wrote — the last site was
        // removed on another device — and must clear this device's list.
        store[ROAMING_CACHE_KEY] = { mutedSites: ['stale.com'] };
        mockCloud(
            okJson({ settings: { mutedSites: { value: '', version: 2, updatedAtMs: 2 } } }),
            okJson({ keys: [] })
        );

        expect((await loadRoamingSettings('https://cloud.example')).mutedSites).toEqual([]);
    });

    it('writes the blacklist back as a newline-joined scalar', async () => {
        fetchMock.mockResolvedValue(okJson({ value: '', version: 1, updatedAtMs: 1 }));

        await putRoamingSetting('https://cloud.example', 'mutedSites', ['a.com', 'b.com']);
        expect(store[TARGET_LANGUAGE_SYNC_KEY]).toBeUndefined();

        const [url, init] = fetchMock.mock.calls[0];
        expect(url).toBe('https://cloud.example/v2/settings/mutedSites');
        expect(JSON.parse(init.body).value).toBe('a.com\nb.com');
    });

    it('does not wipe the real local blacklist when the account has no row yet', async () => {
        // The blacklist lives in `saviMutedSites` (muted-sites.ts) — a DIFFERENT
        // store from the roaming cache. Seeding the "keep what's local" fallback
        // from the roaming cache reads a field that is empty for every existing
        // user, so the mirror wrote [] back over a real list: opening settings
        // (or auto-loading any video) silently un-muted every blacklisted site.
        resetMutedSitesMemo();
        await muteSite('youtube.com');
        mockCloud(okJson({ settings: {} }), okJson({ keys: [] }));

        const loaded = await loadRoamingSettings('https://cloud.example');

        resetMutedSitesMemo();
        expect(await mutedSites()).toEqual(['youtube.com']);
        expect(loaded.mutedSites).toEqual(['youtube.com']);
    });

    it('mirrors the account list into the store the content scripts read', async () => {
        resetMutedSitesMemo();
        await muteSite('stale.com');
        mockCloud(
            okJson({ settings: { mutedSites: { value: 'netflix.com', version: 3, updatedAtMs: 3 } } }),
            okJson({ keys: [] })
        );

        await loadRoamingSettings('https://cloud.example');

        resetMutedSitesMemo();
        expect(await mutedSites()).toEqual(['netflix.com']);
    });

    it('returns defaults when nothing is cached', async () => {
        expect(await getCachedRoamingSettings()).toEqual(DEFAULT_ROAMING_SETTINGS);
    });

    it('loads the language from the KV store and the key from api-keys', async () => {
        mockCloud(
            okJson({
                settings: {
                    targetLanguage: { value: 'es', version: 1, updatedAtMs: 1 },
                    audioSync: { value: { enabled: true }, version: 1, updatedAtMs: 1 },
                },
            }),
            okJson({ keys: [{ id: 'k1', provider: 'opensubtitles', key: 'k-123', exhaustedUntilMs: 0 }] })
        );

        const loaded = await loadRoamingSettings('https://cloud.example');

        expect(loaded).toEqual({
            targetLanguage: 'es',
            nativeLanguage: '',
            openSubtitlesApiKey: 'k-123',
            mutedSites: [],
        });
        expect(store[ROAMING_CACHE_KEY]).toEqual({
            targetLanguage: 'es',
            nativeLanguage: '',
            openSubtitlesApiKey: 'k-123',
            mutedSites: [],
        });
        const urls = fetchMock.mock.calls.map((c) => c[0]);
        expect(urls).toContain('https://cloud.example/v2/settings');
        expect(urls).toContain('https://cloud.example/v2/api-keys?provider=opensubtitles');
        const [, init] = fetchMock.mock.calls[0];
        expect(init.headers.Authorization).toBe('Bearer jwt-1');
    });

    it('skips quota-exhausted keys and rotates to the next usable one', async () => {
        mockCloud(
            okJson({ settings: {} }),
            okJson({
                keys: [
                    { id: 'k1', key: 'spent', exhaustedUntilMs: Date.now() + 60_000 },
                    { id: 'k2', key: 'fresh', exhaustedUntilMs: 0 },
                ],
            })
        );

        const loaded = await loadRoamingSettings('https://cloud.example');

        expect(loaded.openSubtitlesApiKey).toBe('fresh');
    });

    it('falls back to an exhausted key when nothing else exists', async () => {
        mockCloud(
            okJson({ settings: {} }),
            okJson({ keys: [{ id: 'k1', key: 'spent', exhaustedUntilMs: Date.now() + 60_000 }] })
        );

        expect((await loadRoamingSettings('https://cloud.example')).openSubtitlesApiKey).toBe('spent');
    });

    it('keeps the cached key when the api-keys read fails, clears it when the account has none', async () => {
        store[ROAMING_CACHE_KEY] = { targetLanguage: 'es', nativeLanguage: '', openSubtitlesApiKey: 'local-key' };

        // A failed read is indistinguishable from offline — keep the cache.
        mockCloud(okJson({ settings: {} }), { ok: false, status: 500, json: async () => ({}) });
        expect((await loadRoamingSettings('https://cloud.example')).openSubtitlesApiKey).toBe('local-key');

        // An empty list is authoritative: the keys live in savi Settings and
        // this extension can no longer write them, so absence means deleted.
        mockCloud(okJson({ settings: {} }), okJson({ keys: [] }));
        expect((await loadRoamingSettings('https://cloud.example')).openSubtitlesApiKey).toBe('');
    });

    it('keeps a locally-set language when the cloud has no row for it', async () => {
        // EVERY roaming language must survive this, not just the ones the merge
        // happens to name. A key left out of the merge is not merely ignored:
        // normalize() defaults it to '' and the result is written back over the
        // cache, so each settings load silently destroys what the user set.
        store[ROAMING_CACHE_KEY] = { targetLanguage: 'es', nativeLanguage: 'en', openSubtitlesApiKey: '' };
        mockCloud(okJson({ settings: {} }), okJson({ keys: [] }));

        const loaded = await loadRoamingSettings('https://cloud.example');

        expect(loaded.targetLanguage).toBe('es');
        expect(loaded.nativeLanguage).toBe('en');
        // ...and the write-back must not have clobbered it either.
        expect((store[ROAMING_CACHE_KEY] as any).nativeLanguage).toBe('en');
    });

    it('takes the cloud value for the native language when the cloud has one', async () => {
        store[ROAMING_CACHE_KEY] = { targetLanguage: 'ja', nativeLanguage: 'en', openSubtitlesApiKey: '' };
        mockCloud(
            okJson({ settings: { nativeLanguage: { value: 'fr', version: 2, updatedAtMs: 2 } } }),
            okJson({ keys: [] })
        );

        expect((await loadRoamingSettings('https://cloud.example')).nativeLanguage).toBe('fr');
    });

    it('strips a trailing slash from the cloud base URL', async () => {
        mockCloud(okJson({ settings: {} }), okJson({ keys: [] }));
        await loadRoamingSettings('https://cloud.example/');
        expect(fetchMock.mock.calls[0][0]).toBe('https://cloud.example/v2/settings');
    });

    it('keeps the cache when signed out (no token)', async () => {
        store[ROAMING_CACHE_KEY] = { targetLanguage: 'ja', nativeLanguage: '', openSubtitlesApiKey: 'k-9' };
        tokenMock.mockResolvedValue(undefined);

        const loaded = await loadRoamingSettings('https://cloud.example');

        expect(loaded).toEqual({
            targetLanguage: 'ja',
            nativeLanguage: '',
            openSubtitlesApiKey: 'k-9',
            mutedSites: [],
        });
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('keeps the cache when the cloud errors', async () => {
        store[ROAMING_CACHE_KEY] = { targetLanguage: 'ja', nativeLanguage: '', openSubtitlesApiKey: '' };
        fetchMock.mockResolvedValue({ ok: false, status: 500, json: async () => ({}) });

        expect(await loadRoamingSettings('https://cloud.example')).toEqual({
            targetLanguage: 'ja',
            nativeLanguage: '',
            openSubtitlesApiKey: '',
            mutedSites: [],
        });
    });

    it('write-through updates the cache and PUTs the value with an LWW timestamp', async () => {
        fetchMock.mockResolvedValue(okJson({ value: 'es-419', version: 2, updatedAtMs: 2 }));

        const next = await putRoamingSetting('https://cloud.example', 'targetLanguage', 'es-419');

        expect(next.targetLanguage).toBe('es-419');
        expect(store[TARGET_LANGUAGE_SYNC_KEY]).toEqual(expect.any(String));
        expect(store[ROAMING_CACHE_KEY]).toEqual({
            targetLanguage: 'es-419',
            nativeLanguage: '',
            openSubtitlesApiKey: '',
            mutedSites: [],
        });
        const [url, init] = fetchMock.mock.calls[0];
        expect(url).toBe('https://cloud.example/v2/settings/targetLanguage');
        expect(init.method).toBe('PUT');
        const body = JSON.parse(init.body);
        expect(body.value).toBe('es-419');
        expect(typeof body.updatedAtMs).toBe('number');
    });

    it('still caches locally but throws when signed out', async () => {
        tokenMock.mockResolvedValue(undefined);

        await expect(putRoamingSetting('https://cloud.example', 'targetLanguage', 'ja')).rejects.toThrow(/sign in/i);
        expect(store[TARGET_LANGUAGE_SYNC_KEY]).toBeUndefined();
        expect(store[ROAMING_CACHE_KEY]).toEqual({
            targetLanguage: 'ja',
            nativeLanguage: '',
            openSubtitlesApiKey: '',
            mutedSites: [],
        });
    });

    it('caches locally but throws when the cloud rejects the write', async () => {
        fetchMock.mockResolvedValue({ ok: false, status: 400, json: async () => ({}) });

        await expect(putRoamingSetting('https://cloud.example', 'targetLanguage', 'es')).rejects.toThrow(/savi cloud/i);
        expect(store[TARGET_LANGUAGE_SYNC_KEY]).toBeUndefined();
        expect(store[ROAMING_CACHE_KEY]).toEqual({
            targetLanguage: 'es',
            nativeLanguage: '',
            openSubtitlesApiKey: '',
            mutedSites: [],
        });
    });
});
