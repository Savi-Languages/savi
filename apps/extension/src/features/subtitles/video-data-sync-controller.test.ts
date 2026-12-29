/** @jest-environment-options {"url":"https://www.netflix.com/watch/111?trackId=old"} */
// Integration test for the SV-8 savi auto-load glue inside VideoDataSyncController.
// The controller is heavily coupled to Binding/UiFrame/page delegates, so we mock
// those out and exercise the real `_trySaviAutoLoad` path end to end: it fetches
// the roaming target language (fresh from the background, cache as fallback),
// selects the matching detected track (Path A), fetches its subtitle bytes, and
// hands them to Binding.loadSubtitles — or, when no track matches, asks the
// background to fetch from OpenSubtitles (Path B) — and records the language for
// savi capture.
import {
    setupAutoLoad,
    fixture,
    track,
    opensubtitlesCall,
    roamingCacheMock,
} from './video-data-sync-controller.testFixtures';
import { videoDataMatchesEpisode } from './video-data-sync-controller';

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
    setupAutoLoad();
    it('Path A: loads the player track matching the target language', async () => {
        fixture.controller._syncedData = {
            basename: 'Show',
            subtitles: [track('1', 'en', 'English'), track('2', 'es', 'Spanish'), track('3', 'es-CC', 'Spanish [CC]')],
        };

        expect(await fixture.controller._trySaviAutoLoad()).toBe(true);
        expect(fixture.loadSubtitles).toHaveBeenCalledTimes(1);
        expect(fixture.loadSubtitles.mock.calls[0][0][0].name).toBe('Show - Spanish.nfimsc');
        expect(opensubtitlesCall()).toBeUndefined();
        // Records the language for savi capture (the current jsdom host).
        expect(fixture.settingsSet).toHaveBeenCalledWith({
            streamingLastLanguagesSynced: { [window.location.hostname]: ['es'] },
        });
    });

    // The fallback searches a FILM/TV database with a fuzzy query that never
    // returns "nothing" — so its result has to be checked, and on YouTube it
    // should not run at all.
    describe('OpenSubtitles relevance', () => {
        it('discards a result that is not this video', async () => {
            fixture.roamingResponse = { targetLanguage: 'es', openSubtitlesApiKey: 'k-1' };
            fixture.openSubtitlesResponse = {
                ok: true,
                name: 'Hussain_ Who Said No HD (English . +20 Subs).srt',
                content: '1\n00:00:01,000 --> 00:00:02,000\nHola\n',
            };
            fixture.controller._syncedData = {
                basename: 'Garfunkel and Oates - Pregnant Women Are Smug',
                subtitles: [track('1', 'en', 'English')],
            };

            expect(await fixture.controller._trySaviAutoLoad()).toBe(false);
            expect(fixture.loadSubtitles).not.toHaveBeenCalled();
        });

        it('does not query OpenSubtitles at all on YouTube', async () => {
            fixture.pageKey = 'youtube';
            fixture.roamingResponse = { targetLanguage: 'es', openSubtitlesApiKey: 'k-1' };
            fixture.controller._syncedData = {
                basename: 'Garfunkel and Oates - Pregnant Women Are Smug',
                subtitles: [track('1', 'en', 'English')],
            };

            expect(await fixture.controller._trySaviAutoLoad()).toBe(false);
            expect(opensubtitlesCall()).toBeUndefined();
            expect(fixture.loadSubtitles).not.toHaveBeenCalled();
        });
    });

    // SV-41: the gate runs before auto-load, and judges the SPOKEN language.
    describe('language gate', () => {
        it('suppresses auto-load when the spoken language is not the target', async () => {
            fixture.controller._syncedData = {
                basename: 'Show',
                spokenLanguage: 'en',
                // YouTube offers an auto-translated Spanish track on English
                // videos — the false signal that used to switch savi on here.
                subtitles: [track('2', 'es', 'Spanish')],
            };

            expect(await fixture.controller._trySaviAutoLoad()).toBe(false);
            expect(fixture.loadSubtitles).not.toHaveBeenCalled();
            expect(fixture.applySaviLanguageGate).toHaveBeenCalledWith({
                active: false,
                reason: 'mismatch',
                targetLanguage: 'es',
            });
        });

        it('loads as usual when the spoken language matches', async () => {
            fixture.controller._syncedData = {
                basename: 'Show',
                spokenLanguage: 'es-419',
                subtitles: [track('2', 'es', 'Spanish')],
            };

            expect(await fixture.controller._trySaviAutoLoad()).toBe(true);
            expect(fixture.loadSubtitles).toHaveBeenCalledTimes(1);
            expect(fixture.applySaviLanguageGate).toHaveBeenCalledWith({
                active: true,
                reason: 'match',
                targetLanguage: 'es',
            });
        });

        it('fails open when the page gives no spoken language', async () => {
            fixture.controller._syncedData = { basename: 'Show', subtitles: [track('2', 'es', 'Spanish')] };

            expect(await fixture.controller._trySaviAutoLoad()).toBe(true);
            expect(fixture.applySaviLanguageGate).toHaveBeenCalledWith({
                active: true,
                reason: 'unknown',
                targetLanguage: 'es',
            });
        });

        it('fails open when the gate itself throws', async () => {
            // A broken gate must never be why savi went quiet. Note this case
            // would otherwise be a MISMATCH (en vs es), so returning true here
            // proves the failure path won, not the language comparison.
            fixture.applySaviLanguageGate.mockImplementation(() => {
                throw new Error('binding exploded');
            });
            fixture.controller._syncedData = {
                basename: 'Show',
                spokenLanguage: 'en',
                subtitles: [track('2', 'es', 'x')],
            };

            expect(await fixture.controller._trySaviAutoLoad()).toBe(true);
        });

        it('blocks BEFORE the native line ever gets a vote', async () => {
            // The gate judges the spoken language only. A native-language track
            // existing on this English video is precisely the "a track exists"
            // false signal it was built to ignore — so with a native language
            // configured and a matching track present, a mismatch must still
            // load nothing at all, not the native line on its own.
            fixture.roamingResponse = { targetLanguage: 'es', nativeLanguage: 'en', openSubtitlesApiKey: '' };
            fixture.controller._syncedData = {
                basename: 'Show',
                spokenLanguage: 'en',
                subtitles: [track('1', 'en', 'English'), track('2', 'es', 'Spanish')],
            };

            expect(await fixture.controller._trySaviAutoLoad()).toBe(false);
            expect(fixture.loadSubtitles).not.toHaveBeenCalled();
            expect(fixture.applySaviLanguageGate).toHaveBeenCalledWith({
                active: false,
                reason: 'mismatch',
                targetLanguage: 'es',
            });
        });
    });

    it('loads the native track as a second line alongside the target', async () => {
        fixture.roamingResponse = { targetLanguage: 'es', nativeLanguage: 'en', openSubtitlesApiKey: '' };
        fixture.controller._syncedData = {
            basename: 'Show',
            subtitles: [track('1', 'en', 'English'), track('2', 'es', 'Spanish')],
        };

        expect(await fixture.controller._trySaviAutoLoad()).toBe(true);
        const files = fixture.loadSubtitles.mock.calls[0][0];
        expect(files).toHaveLength(2);
        // Target FIRST: asbplayer treats track 0 as the mining source, so the
        // order here decides whether mining yields Spanish or English.
        expect(files[0].name).toBe('Show - Spanish.nfimsc');
        expect(files[1].name).toBe('Show - English.nfimsc');
    });

    it('loads the target alone when the video has no native track', async () => {
        fixture.roamingResponse = { targetLanguage: 'es', nativeLanguage: 'de', openSubtitlesApiKey: '' };
        fixture.controller._syncedData = { basename: 'Show', subtitles: [track('2', 'es', 'Spanish')] };

        expect(await fixture.controller._trySaviAutoLoad()).toBe(true);
        expect(fixture.loadSubtitles.mock.calls[0][0]).toHaveLength(1);
    });

    it('loads the target alone when no native language is configured', async () => {
        fixture.roamingResponse = { targetLanguage: 'es', nativeLanguage: '', openSubtitlesApiKey: '' };
        fixture.controller._syncedData = {
            basename: 'Show',
            subtitles: [track('1', 'en', 'English'), track('2', 'es', 'Spanish')],
        };

        expect(await fixture.controller._trySaviAutoLoad()).toBe(true);
        expect(fixture.loadSubtitles.mock.calls[0][0]).toHaveLength(1);
    });

    it('still auto-loads when the settings predate the native-line field', async () => {
        // A cache written by an older build has no `nativeLanguage`. Reading it
        // must not throw: the catch in _trySaviAutoLoad would swallow it and
        // report "auto-load failed", costing the user their subtitles outright
        // over an optional second line.
        fixture.sendMessage.mockImplementation(async (cmd: any) => {
            if (cmd?.message?.command === 'savi-roaming-settings') throw new Error('no background');
            return undefined;
        });
        roamingCacheMock.mockResolvedValue({ targetLanguage: 'es', openSubtitlesApiKey: '' } as any);
        fixture.controller._syncedData = { basename: 'Show', subtitles: [track('2', 'es', 'Spanish')] };

        expect(await fixture.controller._trySaviAutoLoad()).toBe(true);
        expect(fixture.loadSubtitles).toHaveBeenCalledTimes(1);
    });

    it('does nothing when auto-load is disabled', async () => {
        fixture.getSingle.mockResolvedValue(false);
        fixture.controller._syncedData = { basename: 'Show', subtitles: [track('2', 'es', 'Spanish')] };

        expect(await fixture.controller._trySaviAutoLoad()).toBe(false);
        expect(fixture.loadSubtitles).not.toHaveBeenCalled();
    });

    it.each(['ja', 'ja-JP'])(
        'uses the selected audio language %s only when the target is empty',
        async (audioLanguage) => {
            fixture.roamingResponse = { targetLanguage: '  ', nativeLanguage: '', openSubtitlesApiKey: '' };
            fixture.controller._syncedData = {
                basename: 'Show',
                audioLanguage,
                subtitles: [track('1', 'en', 'English'), track('2', 'ja-CC', 'Japanese [CC]')],
            };
            expect(await fixture.controller._trySaviAutoLoad()).toBe(true);
            expect(fixture.loadSubtitles.mock.calls[0][0][0].name).toBe('Show - Japanese [CC].nfimsc');
            expect(fixture.settingsSet).not.toHaveBeenCalled();
            expect(fixture.loadSubtitles.mock.calls[0][3]).toBe(audioLanguage);
            expect(fixture.roamingResponse.targetLanguage).toBe('  ');
        }
    );

    it('keeps legacy audio language codes matching the player caption metadata', async () => {
        fixture.roamingResponse = { targetLanguage: '', nativeLanguage: '', openSubtitlesApiKey: '' };
        fixture.controller._syncedData = {
            basename: 'Show',
            spokenLanguage: 'iw',
            subtitles: [track('2', 'iw', 'Hebrew')],
        };
        expect(await fixture.controller._trySaviAutoLoad()).toBe(true);
        expect(fixture.loadSubtitles.mock.calls[0][3]).toBe('iw');
        expect(fixture.settingsSet).not.toHaveBeenCalled();
    });

    it('keeps the explicit target even when the selected audio is different', async () => {
        fixture.controller._syncedData = {
            basename: 'Show',
            audioLanguage: 'ja',
            subtitles: [track('1', 'ja-CC', 'Japanese [CC]'), track('2', 'es', 'Spanish')],
        };
        expect(await fixture.controller._trySaviAutoLoad()).toBe(true);
        expect(fixture.loadSubtitles.mock.calls[0][0][0].name).toBe('Show - Spanish.nfimsc');
    });

    it.each([undefined, '', 'und'])(
        'uses reliable spoken metadata when selected audio is unusable (%s)',
        async (audioLanguage) => {
            fixture.roamingResponse = { targetLanguage: '', nativeLanguage: '', openSubtitlesApiKey: '' };
            fixture.controller._syncedData = {
                basename: 'Show',
                audioLanguage,
                spokenLanguage: 'es',
                subtitles: [track('2', 'es', 'Spanish')],
            };
            expect(await fixture.controller._trySaviAutoLoad()).toBe(true);
        }
    );

    it.each(['und', 'zxx', 'mul', 'not a language', ''])(
        'does not infer from unknown or invalid audio language %s',
        async (audioLanguage) => {
            fixture.roamingResponse = { targetLanguage: '', nativeLanguage: '', openSubtitlesApiKey: '' };
            fixture.controller._syncedData = {
                basename: 'Show',
                audioLanguage,
                subtitles: [track('2', 'es', 'Spanish')],
            };
            expect(await fixture.controller._trySaviAutoLoad()).toBe(false);
            expect(fixture.loadSubtitles).not.toHaveBeenCalled();
        }
    );

    it('does nothing when no target language is set', async () => {
        fixture.roamingResponse = { targetLanguage: '', nativeLanguage: '', openSubtitlesApiKey: '' };
        fixture.controller._syncedData = { basename: 'Show', subtitles: [track('2', 'es', 'Spanish')] };

        expect(await fixture.controller._trySaviAutoLoad()).toBe(false);
        expect(fixture.loadSubtitles).not.toHaveBeenCalled();
    });

    it('Path B: falls back to OpenSubtitles when no track matches and a key is set', async () => {
        fixture.roamingResponse = { targetLanguage: 'es', nativeLanguage: '', openSubtitlesApiKey: 'k-1' };
        // The name must actually resemble the query now — an unrelated result
        // is discarded (see the relevance tests below).
        fixture.openSubtitlesResponse = {
            ok: true,
            name: 'Dark.S01E03.es.srt',
            content: '1\n00:00:01,000 --> 00:00:02,000\nHola\n',
        };
        fixture.controller._syncedData = { basename: 'Dark S01E03 Secrets', subtitles: [track('1', 'en', 'English')] };

        expect(await fixture.controller._trySaviAutoLoad()).toBe(true);
        const call = opensubtitlesCall();
        expect(call?.[0].message).toMatchObject({
            command: 'savi-opensubtitles-fetch',
            query: 'Dark',
            languages: 'es',
            seasonNumber: 1,
            episodeNumber: 3,
        });
        expect(fixture.loadSubtitles).toHaveBeenCalledTimes(1);
        expect(fixture.loadSubtitles.mock.calls[0][0][0].name).toBe('Dark.S01E03.es.srt');
        expect(fixture.settingsSet).toHaveBeenCalledWith({
            streamingLastLanguagesSynced: { [window.location.hostname]: ['es'] },
        });
    });

    it('does not use OpenSubtitles when no key is configured', async () => {
        fixture.roamingResponse = { targetLanguage: 'es', nativeLanguage: '', openSubtitlesApiKey: '' };
        fixture.controller._syncedData = { basename: 'Show', subtitles: [track('1', 'en', 'English')] };

        expect(await fixture.controller._trySaviAutoLoad()).toBe(false);
        expect(opensubtitlesCall()).toBeUndefined();
        expect(fixture.loadSubtitles).not.toHaveBeenCalled();
    });

    it('Path B returns false when OpenSubtitles has no result', async () => {
        fixture.roamingResponse = { targetLanguage: 'es', nativeLanguage: '', openSubtitlesApiKey: 'k-1' };
        fixture.openSubtitlesResponse = { ok: false };
        fixture.controller._syncedData = { basename: 'Show', subtitles: [track('1', 'en', 'English')] };

        expect(await fixture.controller._trySaviAutoLoad()).toBe(false);
        expect(fixture.loadSubtitles).not.toHaveBeenCalled();
    });

    it('falls back to the cached roaming settings when the background is unreachable', async () => {
        fixture.sendMessage.mockImplementation(async (cmd: any) => {
            if (cmd?.message?.command === 'savi-roaming-settings') throw new Error('no background');
            return undefined;
        });
        roamingCacheMock.mockResolvedValue({ targetLanguage: 'es', nativeLanguage: '', openSubtitlesApiKey: '' });
        fixture.controller._syncedData = { basename: 'Show', subtitles: [track('2', 'es', 'Spanish')] };

        expect(await fixture.controller._trySaviAutoLoad()).toBe(true);
        expect(fixture.loadSubtitles).toHaveBeenCalledTimes(1);
    });

    it('honors empty-target inference even when the audio is the native language without duplicating tracks', async () => {
        fixture.roamingResponse = { targetLanguage: '', nativeLanguage: 'en', openSubtitlesApiKey: '' };
        fixture.controller._syncedData = {
            audioLanguage: 'en',
            basename: 'Show',
            subtitles: [track('1', 'en', 'English')],
        };
        expect(await fixture.controller._trySaviAutoLoad()).toBe(true);
        expect(fixture.loadSubtitles.mock.calls[0][0]).toHaveLength(1);
        expect(fixture.loadSubtitles.mock.calls[0][3]).toBe('en');
        expect(fixture.settingsSet).not.toHaveBeenCalled();
    });
});
