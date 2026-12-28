/** @jest-environment-options {"url":"https://www.netflix.com/watch/111?trackId=old"} */
// Integration test for the SV-8 savi auto-load glue inside VideoDataSyncController.
// The controller is heavily coupled to Binding/UiFrame/page delegates, so we mock
// those out and exercise the real `_trySaviAutoLoad` path end to end: it fetches
// the roaming target language (fresh from the background, cache as fallback),
// selects the matching detected track (Path A), fetches its subtitle bytes, and
// hands them to Binding.loadSubtitles — or, when no track matches, asks the
// background to fetch from OpenSubtitles (Path B) — and records the language for
// savi capture.

const fakeFrame = { hidden: true, clientIfLoaded: undefined };

jest.mock('../services/binding', () => ({ __esModule: true, default: class {} }));
jest.mock('../services/ui-frame', () => ({
    __esModule: true,
    default: class {},
    uiFrameForHtml: () => fakeFrame,
}));
let pageKey = 'netflix';
jest.mock('../services/pages', () => ({
    currentPageDelegate: async () => ({
        isVideoPage: () => true,
        canAutoSync: () => false,
        config: { key: pageKey },
    }),
}));
jest.mock('../services/localization-fetcher', () => ({ fetchLocalization: async () => ({}) }));
jest.mock('@/services/extension-global-state-provider', () => ({
    ExtensionGlobalStateProvider: class {
        async get() {
            return {};
        }
        async set() {}
    },
}));
jest.mock('@/services/tutorial', () => ({ isOnTutorialPage: () => false }));
jest.mock('@/pages/util', () => ({ extractExtension: (_u: string, e: string) => e }));
jest.mock('@/savi/cloud-settings', () => ({ getCachedRoamingSettings: jest.fn() }));

import VideoDataSyncController, { videoDataMatchesEpisode } from './video-data-sync-controller';
import { getCachedRoamingSettings } from '@/savi/cloud-settings';
import { resetMutedEpisodesMemo } from '@/savi/muted-episodes';

const roamingCacheMock = getCachedRoamingSettings as jest.Mock;

const track = (id: string, language: string, label: string) => ({
    id,
    language,
    label,
    url: `https://sub/${id}.vtt`,
    extension: 'nfimsc',
});

describe('videoDataMatchesEpisode', () => {
    it('rejects an identified Netflix response after the page changes', () => {
        expect(videoDataMatchesEpisode('netflix:111', 'netflix:222')).toBe(false);
        expect(videoDataMatchesEpisode('netflix:111', undefined)).toBe(false);
    });

    it('accepts the current episode and unidentified legacy integrations', () => {
        expect(videoDataMatchesEpisode('netflix:111', 'netflix:111')).toBe(true);
        expect(videoDataMatchesEpisode(undefined, 'netflix:111')).toBe(true);
    });
});

describe('VideoDataSyncController savi auto-load (SV-8)', () => {
    let loadSubtitles: jest.Mock;
    let getSingle: jest.Mock;
    let settingsSet: jest.Mock;
    let sendMessage: jest.Mock;
    let controller: any;
    // Replies the background gives for each command the controller sends.
    let roamingResponse: any;
    let openSubtitlesResponse: any;
    let applySaviLanguageGate: jest.Mock;

    const makeController = () =>
        new VideoDataSyncController(
            { loadSubtitles, settings: { set: settingsSet }, applySaviLanguageGate } as any,
            { getSingle } as any
        );

    const opensubtitlesCall = () =>
        sendMessage.mock.calls.find((c) => c[0]?.message?.command === 'savi-opensubtitles-fetch');

    beforeEach(() => {
        loadSubtitles = jest.fn().mockResolvedValue(true);
        getSingle = jest.fn().mockResolvedValue(true); // saviAutoLoadSubtitles
        settingsSet = jest.fn().mockResolvedValue(undefined);
        roamingResponse = { targetLanguage: 'es', nativeLanguage: '', openSubtitlesApiKey: '' };
        openSubtitlesResponse = { ok: false };
        sendMessage = jest.fn(async (cmd: any) => {
            const command = cmd?.message?.command;
            if (command === 'savi-roaming-settings') return roamingResponse;
            if (command === 'savi-opensubtitles-fetch') return openSubtitlesResponse;
            return undefined;
        });
        roamingCacheMock.mockReset();
        roamingCacheMock.mockResolvedValue({ targetLanguage: '', openSubtitlesApiKey: '' });
        applySaviLanguageGate = jest.fn();
        pageKey = 'netflix'; // per-test override; YouTube skips OpenSubtitles
        // The mute list keeps an in-process mirror; drop it so tests don't
        // inherit each other's storage view.
        resetMutedEpisodesMemo();
        // storage.local backs the muted-episode list the gate consults.
        (globalThis as any).browser = {
            runtime: { getURL: (p: string) => p, sendMessage },
            storage: { local: { get: async () => ({}), set: async () => {} } },
        };
        (globalThis as any).fetch = jest.fn().mockResolvedValue({
            ok: true,
            // "WEBVTT" bytes — jsdom's jest env has no global TextEncoder.
            arrayBuffer: async () => new Uint8Array([87, 69, 66, 86, 84, 84]).buffer,
        });
        controller = makeController();
    });

    it('Path A: loads the player track matching the target language', async () => {
        controller._syncedData = {
            basename: 'Show',
            subtitles: [track('1', 'en', 'English'), track('2', 'es', 'Spanish'), track('3', 'es-CC', 'Spanish [CC]')],
        };

        expect(await controller._trySaviAutoLoad()).toBe(true);
        expect(loadSubtitles).toHaveBeenCalledTimes(1);
        expect(loadSubtitles.mock.calls[0][0][0].name).toBe('Show - Spanish.nfimsc');
        expect(opensubtitlesCall()).toBeUndefined();
        // Records the language for savi capture (the current jsdom host).
        expect(settingsSet).toHaveBeenCalledWith({
            streamingLastLanguagesSynced: { [window.location.hostname]: ['es'] },
        });
    });

    // The fallback searches a FILM/TV database with a fuzzy query that never
    // returns "nothing" — so its result has to be checked, and on YouTube it
    // should not run at all.
    describe('OpenSubtitles relevance', () => {
        it('discards a result that is not this video', async () => {
            roamingResponse = { targetLanguage: 'es', openSubtitlesApiKey: 'k-1' };
            openSubtitlesResponse = {
                ok: true,
                name: 'Hussain_ Who Said No HD (English . +20 Subs).srt',
                content: '1\n00:00:01,000 --> 00:00:02,000\nHola\n',
            };
            controller._syncedData = {
                basename: 'Garfunkel and Oates - Pregnant Women Are Smug',
                subtitles: [track('1', 'en', 'English')],
            };

            expect(await controller._trySaviAutoLoad()).toBe(false);
            expect(loadSubtitles).not.toHaveBeenCalled();
        });

        it('does not query OpenSubtitles at all on YouTube', async () => {
            pageKey = 'youtube';
            roamingResponse = { targetLanguage: 'es', openSubtitlesApiKey: 'k-1' };
            controller._syncedData = {
                basename: 'Garfunkel and Oates - Pregnant Women Are Smug',
                subtitles: [track('1', 'en', 'English')],
            };

            expect(await controller._trySaviAutoLoad()).toBe(false);
            expect(opensubtitlesCall()).toBeUndefined();
            expect(loadSubtitles).not.toHaveBeenCalled();
        });
    });

    // SV-41: the gate runs before auto-load, and judges the SPOKEN language.
    describe('language gate', () => {
        it('suppresses auto-load when the spoken language is not the target', async () => {
            controller._syncedData = {
                basename: 'Show',
                spokenLanguage: 'en',
                // YouTube offers an auto-translated Spanish track on English
                // videos — the false signal that used to switch savi on here.
                subtitles: [track('2', 'es', 'Spanish')],
            };

            expect(await controller._trySaviAutoLoad()).toBe(false);
            expect(loadSubtitles).not.toHaveBeenCalled();
            expect(applySaviLanguageGate).toHaveBeenCalledWith({
                active: false,
                reason: 'mismatch',
                targetLanguage: 'es',
            });
        });

        it('loads as usual when the spoken language matches', async () => {
            controller._syncedData = {
                basename: 'Show',
                spokenLanguage: 'es-419',
                subtitles: [track('2', 'es', 'Spanish')],
            };

            expect(await controller._trySaviAutoLoad()).toBe(true);
            expect(loadSubtitles).toHaveBeenCalledTimes(1);
            expect(applySaviLanguageGate).toHaveBeenCalledWith({
                active: true,
                reason: 'match',
                targetLanguage: 'es',
            });
        });

        it('fails open when the page gives no spoken language', async () => {
            controller._syncedData = { basename: 'Show', subtitles: [track('2', 'es', 'Spanish')] };

            expect(await controller._trySaviAutoLoad()).toBe(true);
            expect(applySaviLanguageGate).toHaveBeenCalledWith({
                active: true,
                reason: 'unknown',
                targetLanguage: 'es',
            });
        });

        it('fails open when the gate itself throws', async () => {
            // A broken gate must never be why savi went quiet. Note this case
            // would otherwise be a MISMATCH (en vs es), so returning true here
            // proves the failure path won, not the language comparison.
            applySaviLanguageGate.mockImplementation(() => {
                throw new Error('binding exploded');
            });
            controller._syncedData = { basename: 'Show', spokenLanguage: 'en', subtitles: [track('2', 'es', 'x')] };

            expect(await controller._trySaviAutoLoad()).toBe(true);
        });

        it('blocks BEFORE the native line ever gets a vote', async () => {
            // The gate judges the spoken language only. A native-language track
            // existing on this English video is precisely the "a track exists"
            // false signal it was built to ignore — so with a native language
            // configured and a matching track present, a mismatch must still
            // load nothing at all, not the native line on its own.
            roamingResponse = { targetLanguage: 'es', nativeLanguage: 'en', openSubtitlesApiKey: '' };
            controller._syncedData = {
                basename: 'Show',
                spokenLanguage: 'en',
                subtitles: [track('1', 'en', 'English'), track('2', 'es', 'Spanish')],
            };

            expect(await controller._trySaviAutoLoad()).toBe(false);
            expect(loadSubtitles).not.toHaveBeenCalled();
            expect(applySaviLanguageGate).toHaveBeenCalledWith({
                active: false,
                reason: 'mismatch',
                targetLanguage: 'es',
            });
        });
    });

    it('loads the native track as a second line alongside the target', async () => {
        roamingResponse = { targetLanguage: 'es', nativeLanguage: 'en', openSubtitlesApiKey: '' };
        controller._syncedData = {
            basename: 'Show',
            subtitles: [track('1', 'en', 'English'), track('2', 'es', 'Spanish')],
        };

        expect(await controller._trySaviAutoLoad()).toBe(true);
        const files = loadSubtitles.mock.calls[0][0];
        expect(files).toHaveLength(2);
        // Target FIRST: asbplayer treats track 0 as the mining source, so the
        // order here decides whether mining yields Spanish or English.
        expect(files[0].name).toBe('Show - Spanish.nfimsc');
        expect(files[1].name).toBe('Show - English.nfimsc');
    });

    it('loads the target alone when the video has no native track', async () => {
        roamingResponse = { targetLanguage: 'es', nativeLanguage: 'de', openSubtitlesApiKey: '' };
        controller._syncedData = { basename: 'Show', subtitles: [track('2', 'es', 'Spanish')] };

        expect(await controller._trySaviAutoLoad()).toBe(true);
        expect(loadSubtitles.mock.calls[0][0]).toHaveLength(1);
    });

    it('loads the target alone when no native language is configured', async () => {
        roamingResponse = { targetLanguage: 'es', nativeLanguage: '', openSubtitlesApiKey: '' };
        controller._syncedData = {
            basename: 'Show',
            subtitles: [track('1', 'en', 'English'), track('2', 'es', 'Spanish')],
        };

        expect(await controller._trySaviAutoLoad()).toBe(true);
        expect(loadSubtitles.mock.calls[0][0]).toHaveLength(1);
    });

    it('still auto-loads when the settings predate the native-line field', async () => {
        // A cache written by an older build has no `nativeLanguage`. Reading it
        // must not throw: the catch in _trySaviAutoLoad would swallow it and
        // report "auto-load failed", costing the user their subtitles outright
        // over an optional second line.
        sendMessage.mockImplementation(async (cmd: any) => {
            if (cmd?.message?.command === 'savi-roaming-settings') throw new Error('no background');
            return undefined;
        });
        roamingCacheMock.mockResolvedValue({ targetLanguage: 'es', openSubtitlesApiKey: '' } as any);
        controller._syncedData = { basename: 'Show', subtitles: [track('2', 'es', 'Spanish')] };

        expect(await controller._trySaviAutoLoad()).toBe(true);
        expect(loadSubtitles).toHaveBeenCalledTimes(1);
    });

    it('does nothing when auto-load is disabled', async () => {
        getSingle.mockResolvedValue(false);
        controller._syncedData = { basename: 'Show', subtitles: [track('2', 'es', 'Spanish')] };

        expect(await controller._trySaviAutoLoad()).toBe(false);
        expect(loadSubtitles).not.toHaveBeenCalled();
    });

    it.each(['ja', 'ja-JP'])(
        'uses the selected audio language %s only when the target is empty',
        async (audioLanguage) => {
            roamingResponse = { targetLanguage: '  ', nativeLanguage: '', openSubtitlesApiKey: '' };
            controller._syncedData = {
                basename: 'Show',
                audioLanguage,
                subtitles: [track('1', 'en', 'English'), track('2', 'ja-CC', 'Japanese [CC]')],
            };
            expect(await controller._trySaviAutoLoad()).toBe(true);
            expect(loadSubtitles.mock.calls[0][0][0].name).toBe('Show - Japanese [CC].nfimsc');
            expect(settingsSet).not.toHaveBeenCalled();
            expect(loadSubtitles.mock.calls[0][3]).toBe(audioLanguage);
            expect(roamingResponse.targetLanguage).toBe('  ');
        }
    );

    it('keeps legacy audio language codes matching the player caption metadata', async () => {
        roamingResponse = { targetLanguage: '', nativeLanguage: '', openSubtitlesApiKey: '' };
        controller._syncedData = { basename: 'Show', spokenLanguage: 'iw', subtitles: [track('2', 'iw', 'Hebrew')] };
        expect(await controller._trySaviAutoLoad()).toBe(true);
        expect(loadSubtitles.mock.calls[0][3]).toBe('iw');
        expect(settingsSet).not.toHaveBeenCalled();
    });

    it('keeps the explicit target even when the selected audio is different', async () => {
        controller._syncedData = {
            basename: 'Show',
            audioLanguage: 'ja',
            subtitles: [track('1', 'ja-CC', 'Japanese [CC]'), track('2', 'es', 'Spanish')],
        };
        expect(await controller._trySaviAutoLoad()).toBe(true);
        expect(loadSubtitles.mock.calls[0][0][0].name).toBe('Show - Spanish.nfimsc');
    });

    it.each([undefined, '', 'und'])(
        'uses reliable spoken metadata when selected audio is unusable (%s)',
        async (audioLanguage) => {
            roamingResponse = { targetLanguage: '', nativeLanguage: '', openSubtitlesApiKey: '' };
            controller._syncedData = {
                basename: 'Show',
                audioLanguage,
                spokenLanguage: 'es',
                subtitles: [track('2', 'es', 'Spanish')],
            };
            expect(await controller._trySaviAutoLoad()).toBe(true);
        }
    );

    it.each(['und', 'zxx', 'mul', 'not a language', ''])(
        'does not infer from unknown or invalid audio language %s',
        async (audioLanguage) => {
            roamingResponse = { targetLanguage: '', nativeLanguage: '', openSubtitlesApiKey: '' };
            controller._syncedData = { basename: 'Show', audioLanguage, subtitles: [track('2', 'es', 'Spanish')] };
            expect(await controller._trySaviAutoLoad()).toBe(false);
            expect(loadSubtitles).not.toHaveBeenCalled();
        }
    );

    it('does nothing when no target language is set', async () => {
        roamingResponse = { targetLanguage: '', nativeLanguage: '', openSubtitlesApiKey: '' };
        controller._syncedData = { basename: 'Show', subtitles: [track('2', 'es', 'Spanish')] };

        expect(await controller._trySaviAutoLoad()).toBe(false);
        expect(loadSubtitles).not.toHaveBeenCalled();
    });

    it('Path B: falls back to OpenSubtitles when no track matches and a key is set', async () => {
        roamingResponse = { targetLanguage: 'es', nativeLanguage: '', openSubtitlesApiKey: 'k-1' };
        // The name must actually resemble the query now — an unrelated result
        // is discarded (see the relevance tests below).
        openSubtitlesResponse = {
            ok: true,
            name: 'Dark.S01E03.es.srt',
            content: '1\n00:00:01,000 --> 00:00:02,000\nHola\n',
        };
        controller._syncedData = { basename: 'Dark S01E03 Secrets', subtitles: [track('1', 'en', 'English')] };

        expect(await controller._trySaviAutoLoad()).toBe(true);
        const call = opensubtitlesCall();
        expect(call?.[0].message).toMatchObject({
            command: 'savi-opensubtitles-fetch',
            query: 'Dark',
            languages: 'es',
            seasonNumber: 1,
            episodeNumber: 3,
        });
        expect(loadSubtitles).toHaveBeenCalledTimes(1);
        expect(loadSubtitles.mock.calls[0][0][0].name).toBe('Dark.S01E03.es.srt');
        expect(settingsSet).toHaveBeenCalledWith({
            streamingLastLanguagesSynced: { [window.location.hostname]: ['es'] },
        });
    });

    it('does not use OpenSubtitles when no key is configured', async () => {
        roamingResponse = { targetLanguage: 'es', nativeLanguage: '', openSubtitlesApiKey: '' };
        controller._syncedData = { basename: 'Show', subtitles: [track('1', 'en', 'English')] };

        expect(await controller._trySaviAutoLoad()).toBe(false);
        expect(opensubtitlesCall()).toBeUndefined();
        expect(loadSubtitles).not.toHaveBeenCalled();
    });

    it('Path B returns false when OpenSubtitles has no result', async () => {
        roamingResponse = { targetLanguage: 'es', nativeLanguage: '', openSubtitlesApiKey: 'k-1' };
        openSubtitlesResponse = { ok: false };
        controller._syncedData = { basename: 'Show', subtitles: [track('1', 'en', 'English')] };

        expect(await controller._trySaviAutoLoad()).toBe(false);
        expect(loadSubtitles).not.toHaveBeenCalled();
    });

    it('falls back to the cached roaming settings when the background is unreachable', async () => {
        sendMessage.mockImplementation(async (cmd: any) => {
            if (cmd?.message?.command === 'savi-roaming-settings') throw new Error('no background');
            return undefined;
        });
        roamingCacheMock.mockResolvedValue({ targetLanguage: 'es', nativeLanguage: '', openSubtitlesApiKey: '' });
        controller._syncedData = { basename: 'Show', subtitles: [track('2', 'es', 'Spanish')] };

        expect(await controller._trySaviAutoLoad()).toBe(true);
        expect(loadSubtitles).toHaveBeenCalledTimes(1);
    });

    it('honors empty-target inference even when the audio is the native language without duplicating tracks', async () => {
        roamingResponse = { targetLanguage: '', nativeLanguage: 'en', openSubtitlesApiKey: '' };
        controller._syncedData = { audioLanguage: 'en', basename: 'Show', subtitles: [track('1', 'en', 'English')] };
        expect(await controller._trySaviAutoLoad()).toBe(true);
        expect(loadSubtitles.mock.calls[0][0]).toHaveLength(1);
        expect(loadSubtitles.mock.calls[0][3]).toBe('en');
        expect(settingsSet).not.toHaveBeenCalled();
    });

    describe('episode-safe controller wiring', () => {
        it.each(['_syncData', '_syncDataArray'])(
            'keeps a good primary track when an optional track fails in %s',
            async (method) => {
                controller._reportError = jest.fn().mockResolvedValue(undefined);
                const primary = { ...track('1', 'es', 'Spanish'), name: 'Spanish' };
                const secondary = { ...track('2', 'en', 'English'), name: 'English', url: 'lazy' };
                const listener = (e: Event) =>
                    document.dispatchEvent(
                        new CustomEvent('asbplayer-synced-language-data', {
                            detail: {
                                requestId: (e as CustomEvent).detail.requestId,
                                error: 'Optional track unavailable',
                            },
                        })
                    );
                document.addEventListener('asbplayer-get-synced-language-data', listener);
                try {
                    expect(await controller[method]([primary, secondary])).toBe(true);
                    expect(loadSubtitles).toHaveBeenCalledTimes(1);
                    expect(loadSubtitles.mock.calls[0][0]).toHaveLength(1);
                    expect(loadSubtitles.mock.calls[0][3]).toBe('es');
                    expect(controller._reportError).not.toHaveBeenCalled();
                } finally {
                    document.removeEventListener('asbplayer-get-synced-language-data', listener);
                }
            }
        );

        it.each(['_syncData', '_syncDataArray'])(
            'reports failure of the first real track after an empty slot in %s',
            async (method) => {
                controller._reportError = jest.fn().mockResolvedValue(undefined);
                const empty = { ...track('0', '-', 'None'), name: 'None', url: '-' };
                const primary = { ...track('1', 'ja', 'Japanese'), name: 'Japanese', url: 'lazy' };
                const listener = (e: Event) =>
                    document.dispatchEvent(
                        new CustomEvent('asbplayer-synced-language-data', {
                            detail: { requestId: (e as CustomEvent).detail.requestId, error: 'Track unavailable' },
                        })
                    );
                document.addEventListener('asbplayer-get-synced-language-data', listener);
                try {
                    expect(await controller[method]([empty, primary, empty])).toBe(false);
                    expect(loadSubtitles).not.toHaveBeenCalled();
                    expect(controller._reportError).toHaveBeenCalledWith(expect.stringContaining('Track unavailable'));
                } finally {
                    document.removeEventListener('asbplayer-get-synced-language-data', listener);
                }
            }
        );

        it('does not commit a slower selection on the same video', async () => {
            let finish!: (result: unknown[]) => void;
            const first = new Promise<unknown[]>((resolve) => {
                finish = resolve;
            });
            controller._subtitlesForUrl = jest
                .fn()
                .mockReturnValueOnce(first)
                .mockResolvedValueOnce([{ name: 'New.vtt', base64: '' }]);
            const older = controller._syncData([track('asr', 'ja', 'Japanese')]);
            expect(await controller._syncData([track('creator', 'ja', 'Japanese')])).toBe(true);
            finish([{ name: 'Old.vtt', base64: '' }]);
            expect(await older).toBe(false);
            expect(loadSubtitles).toHaveBeenCalledTimes(1);
        });

        it('does not replace a failed primary track with the native track', async () => {
            controller._subtitlesForUrl = jest
                .fn()
                .mockResolvedValueOnce(undefined)
                .mockResolvedValueOnce([{ name: 'English.vtt', base64: '' }]);
            expect(await controller._syncData([track('1', 'es', 'Spanish'), track('2', 'en', 'English')])).toBe(false);
            expect(loadSubtitles).not.toHaveBeenCalled();
        });

        it('still discards the primary when the secondary response belongs to a stale episode', async () => {
            const listener = (e: Event) =>
                document.dispatchEvent(
                    new CustomEvent('asbplayer-synced-language-data', {
                        detail: { requestId: (e as CustomEvent).detail.requestId, stale: true },
                    })
                );
            document.addEventListener('asbplayer-get-synced-language-data', listener);
            try {
                expect(
                    await controller._syncData([
                        track('1', 'es', 'Spanish'),
                        { ...track('2', 'en', 'English'), url: 'lazy' },
                    ])
                ).toBe(false);
                expect(loadSubtitles).not.toHaveBeenCalled();
            } finally {
                document.removeEventListener('asbplayer-get-synced-language-data', listener);
            }
        });

        it.each(['_syncData', '_syncDataArray'])('accepts Netflix query-only changes during %s', async (method) => {
            const originalUrl = window.location.href;
            controller._syncedData = { sourceUrl: originalUrl, basename: 'Show' };
            const originalFetch = global.fetch;
            global.fetch = jest.fn(async () => {
                window.history.replaceState({}, '', '/watch/111?trackId=new');
                return { ok: true, arrayBuffer: async () => new Uint8Array([87]).buffer } as Response;
            });
            try {
                expect(await controller[method]([{ ...track('1', 'es', 'Spanish'), name: 'Spanish' }])).toBe(true);
                expect(loadSubtitles).toHaveBeenCalledTimes(1);
            } finally {
                global.fetch = originalFetch;
                window.history.replaceState({}, '', originalUrl);
            }
        });

        it('accepts a current Netflix player whose id differs from the watch URL', async () => {
            controller._syncedDataRequestId = 'current';
            controller._buildModel = jest.fn().mockResolvedValue({});
            await controller._setSyncedData({
                requestId: 'current',
                sourceUrl: window.location.href,
                episodeId: 'netflix:playable-not-url-id',
                basename: 'Show',
                subtitles: [track('2', 'es', 'Spanish')],
            });
            expect(loadSubtitles).toHaveBeenCalledTimes(1);
        });

        it('ignores a superseded request even when its URL matches', async () => {
            controller._syncedDataRequestId = 'new';
            controller._scheduleEpisodeSyncRetry = jest.fn();
            await controller._setSyncedData({
                requestId: 'old',
                sourceUrl: window.location.href,
                basename: 'Old',
                subtitles: [track('2', 'es', 'Spanish')],
            });
            expect(loadSubtitles).not.toHaveBeenCalled();
            expect(controller._syncedData).toBeUndefined();
            expect(controller._scheduleEpisodeSyncRetry).not.toHaveBeenCalled();
        });

        it('rejects a response after navigation using the captured URL, not the player id', async () => {
            controller._syncedDataRequestId = 'current';
            controller._scheduleEpisodeSyncRetry = jest.fn();
            await controller._setSyncedData({
                requestId: 'current',
                sourceUrl: new URL('/watch/222', window.location.href).href,
                basename: 'Old',
                subtitles: [track('2', 'es', 'Spanish')],
            });
            expect(loadSubtitles).not.toHaveBeenCalled();
            expect(controller._scheduleEpisodeSyncRetry).toHaveBeenCalledTimes(1);
        });

        it.each(['_syncData', '_syncDataArray'])('rejects navigation during %s downloads', async (method) => {
            const originalUrl = window.location.href;
            controller._syncedData = { sourceUrl: originalUrl, basename: 'Show', subtitles: [] };
            (globalThis.fetch as jest.Mock).mockImplementation(async () => {
                window.history.replaceState({}, '', '/next');
                return { ok: true, arrayBuffer: async () => new ArrayBuffer(0) };
            });
            try {
                expect(await controller[method]([{ ...track('2', 'es', 'Spanish'), name: 'Spanish' }])).toBe(false);
                expect(loadSubtitles).not.toHaveBeenCalled();
            } finally {
                window.history.replaceState({}, '', originalUrl);
            }
        });

        it.each(['_syncData', '_syncDataArray'])(
            'does not let an older %s download overwrite a newer request on the same URL',
            async (method) => {
                controller._syncedDataRequestId = 'old';
                controller._syncedData = { requestId: 'old', sourceUrl: window.location.href, basename: 'Old' };
                (globalThis.fetch as jest.Mock).mockImplementation(async () => {
                    controller._syncedDataRequestId = 'new';
                    return { ok: true, arrayBuffer: async () => new ArrayBuffer(0) };
                });
                expect(await controller[method]([{ ...track('2', 'es', 'Spanish'), name: 'Spanish' }])).toBe(false);
                expect(loadSubtitles).not.toHaveBeenCalled();
            }
        );

        it.each(['_syncData', '_syncDataArray'])(
            'suppresses a fetch error from a superseded %s request',
            async (method) => {
                controller._reportError = jest.fn();
                controller._syncedDataRequestId = 'old';
                controller._syncedData = { requestId: 'old', sourceUrl: window.location.href, basename: 'Old' };
                (globalThis.fetch as jest.Mock).mockImplementation(async () => {
                    controller._syncedDataRequestId = 'new';
                    throw new Error('Network request failed');
                });

                expect(await controller[method]([{ ...track('1', 'es', 'Spanish'), name: 'Spanish' }])).toBe(false);
                expect(loadSubtitles).not.toHaveBeenCalled();
                expect(controller._reportError).not.toHaveBeenCalled();
            }
        );

        it.each(['_syncData', '_syncDataArray'])(
            'suppresses a response body error after navigation during %s',
            async (method) => {
                const originalUrl = window.location.href;
                controller._reportError = jest.fn();
                controller._syncedData = { sourceUrl: originalUrl, basename: 'Old' };
                (globalThis.fetch as jest.Mock).mockResolvedValue({
                    ok: true,
                    arrayBuffer: async () => {
                        window.history.replaceState({}, '', '/watch/222');
                        throw new Error('Response body failed');
                    },
                });

                try {
                    expect(await controller[method]([{ ...track('1', 'es', 'Spanish'), name: 'Spanish' }])).toBe(false);
                    expect(loadSubtitles).not.toHaveBeenCalled();
                    expect(controller._reportError).not.toHaveBeenCalled();
                } finally {
                    window.history.replaceState({}, '', originalUrl);
                }
            }
        );

        it.each(['_syncData', '_syncDataArray'])(
            'stops before requesting an optional track after a superseded %s download',
            async (method) => {
                controller._syncedDataRequestId = 'old';
                controller._syncedData = { requestId: 'old', sourceUrl: window.location.href, basename: 'Old' };
                (globalThis.fetch as jest.Mock).mockImplementationOnce(async () => {
                    controller._syncedDataRequestId = 'new';
                    return { ok: true, arrayBuffer: async () => new ArrayBuffer(0) };
                });

                expect(
                    await controller[method]([
                        { ...track('1', 'es', 'Spanish'), name: 'Spanish' },
                        { ...track('2', 'en', 'English'), name: 'English' },
                    ])
                ).toBe(false);
                expect(globalThis.fetch).toHaveBeenCalledTimes(1);
                expect(loadSubtitles).not.toHaveBeenCalled();
            }
        );

        it.each([true, false])('remembers picker choices only after a current load (current: %s)', async (current) => {
            controller._hideAndResume = jest.fn();
            controller._syncedDataRequestId = 'old';
            controller._syncedData = { requestId: 'old', sourceUrl: window.location.href, basename: 'Old' };
            loadSubtitles.mockImplementation(async (_files, _flatten, _id, _language, isCurrent: () => boolean) => {
                expect(settingsSet).not.toHaveBeenCalled();
                if (!current) controller._syncedDataRequestId = 'new';
                return isCurrent();
            });
            const onMessage = jest.fn();
            const frame = {
                ...fakeFrame,
                bind: jest.fn().mockResolvedValue(true),
                client: jest.fn().mockResolvedValue({ onMessage }),
                show: jest.fn(),
            };
            controller._frame = frame;
            await controller._client();

            await onMessage.mock.calls[0][0]({
                command: 'confirm',
                shouldRememberTrackChoices: true,
                data: [{ ...track('1', 'es', 'Spanish'), name: 'Spanish' }],
            });

            if (current) {
                expect(settingsSet).toHaveBeenCalledWith({
                    streamingLastLanguagesSynced: { [window.location.hostname]: ['es'] },
                });
                expect(controller._hideAndResume).toHaveBeenCalledTimes(1);
            } else {
                expect(settingsSet).not.toHaveBeenCalled();
                expect(controller._hideAndResume).not.toHaveBeenCalled();
            }
        });

        it('correlates both lazy responses but only applies the latest player selection', async () => {
            controller._syncedData = {
                sourceUrl: window.location.href,
                episodeId: 'netflix:playable',
                basename: 'Show',
                subtitles: [],
            };
            const requests: any[] = [];
            const listener = (e: Event) => {
                requests.push((e as CustomEvent).detail);
            };
            document.addEventListener('asbplayer-get-synced-language-data', listener);
            try {
                const first = controller._syncData([{ ...track('2', 'es', 'Spanish'), url: 'lazy' }]);
                const second = controller._syncData([{ ...track('1', 'en', 'English'), url: 'lazy' }]);
                for (const request of requests.slice().reverse()) {
                    document.dispatchEvent(
                        new CustomEvent('asbplayer-synced-language-data', {
                            detail: {
                                requestId: request.requestId,
                                sourceUrl: window.location.href,
                                episodeId: 'netflix:playable',
                                basename: 'Show',
                                subtitles: [track(request.language, request.language, request.language)],
                            },
                        })
                    );
                }
                expect(await Promise.all([first, second])).toEqual([false, true]);
                expect(loadSubtitles).toHaveBeenCalledTimes(1);
                expect(loadSubtitles.mock.calls[0][3]).toBe('en');
                expect(globalThis.fetch).toHaveBeenCalledWith('https://sub/es.vtt');
                expect(globalThis.fetch).toHaveBeenCalledWith('https://sub/en.vtt');
            } finally {
                document.removeEventListener('asbplayer-get-synced-language-data', listener);
            }
        });

        it('never reports a stale lazy download as successful or loads empty subtitles', async () => {
            controller._syncedData = { episodeId: 'netflix:old', sourceUrl: window.location.href, basename: 'Show' };
            const listener = (e: Event) =>
                document.dispatchEvent(
                    new CustomEvent('asbplayer-synced-language-data', {
                        detail: { requestId: (e as CustomEvent).detail.requestId, stale: true },
                    })
                );
            document.addEventListener('asbplayer-get-synced-language-data', listener);
            try {
                expect(await controller._syncData([{ ...track('2', 'es', 'Spanish'), url: 'lazy' }])).toBe(false);
                expect(loadSubtitles).not.toHaveBeenCalled();
            } finally {
                document.removeEventListener('asbplayer-get-synced-language-data', listener);
            }
        });

        it('times out an unanswered lazy request and removes its listener', async () => {
            jest.useFakeTimers();
            const removed = jest.spyOn(document, 'removeEventListener');
            controller._reportError = jest.fn().mockResolvedValue(undefined);
            try {
                const pending = controller._syncData([{ ...track('2', 'es', 'Spanish'), url: 'lazy' }]);
                await jest.advanceTimersByTimeAsync(20000);
                expect(await pending).toBe(false);
                expect(controller._reportError).toHaveBeenCalledWith(expect.stringContaining('Timed out'));
                expect(removed).toHaveBeenCalledWith('asbplayer-synced-language-data', expect.any(Function), false);
                expect(loadSubtitles).not.toHaveBeenCalled();
            } finally {
                removed.mockRestore();
                jest.useRealTimers();
            }
        });

        it('threads the selected episode through the picker confirm download path', async () => {
            controller._syncedData = { episodeId: 'netflix:111', subtitles: [] };
            controller._subtitlesForUrl = jest.fn().mockResolvedValue([]);

            await controller._syncDataArray([
                {
                    name: 'Spanish',
                    language: 'es',
                    extension: 'vtt',
                    url: 'lazy',
                },
            ]);

            expect(controller._subtitlesForUrl).toHaveBeenCalledWith(
                'Spanish',
                'es',
                'vtt',
                'lazy',
                undefined,
                'netflix:111',
                undefined
            );
        });

        it('re-requests page data after a mismatched identified response, with a bounded retry count', async () => {
            jest.useFakeTimers();
            controller._dispatchSyncedDataRequest = jest.fn().mockResolvedValue(undefined);

            try {
                for (let attempt = 0; attempt < 4; attempt++) {
                    await controller._setSyncedData({ sourceUrl: window.location.href + 'stale', stale: true });
                    await jest.advanceTimersByTimeAsync(500);
                }

                expect(controller._dispatchSyncedDataRequest).toHaveBeenCalledTimes(3);
            } finally {
                jest.useRealTimers();
            }
        });

        it('does not remember an auto-loaded language when the page changed during download', async () => {
            controller._syncedData = {
                basename: 'Show',
                subtitles: [track('2', 'es', 'Spanish')],
            };
            controller._syncData = jest.fn().mockResolvedValue(false);

            expect(await controller._trySaviAutoLoad()).toBe(false);
            expect(settingsSet).not.toHaveBeenCalled();
        });
    });
});
