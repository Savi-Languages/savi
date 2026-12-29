/** @jest-environment-options {"url":"https://www.netflix.com/watch/111?trackId=old"} */
import { setupAutoLoad, fixture, track, fakeFrame } from './video-data-sync-controller.testFixtures';

describe('VideoDataSyncController savi auto-load (SV-8)', () => {
    setupAutoLoad();

    describe('episode-safe controller wiring', () => {
        it.each(['_syncData', '_syncDataArray'])(
            'keeps a good primary track when an optional track fails in %s',
            async (method) => {
                fixture.controller._reportError = jest.fn().mockResolvedValue(undefined);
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
                    expect(await fixture.controller[method]([primary, secondary])).toBe(true);
                    expect(fixture.loadSubtitles).toHaveBeenCalledTimes(1);
                    expect(fixture.loadSubtitles.mock.calls[0][0]).toHaveLength(1);
                    expect(fixture.loadSubtitles.mock.calls[0][3]).toBe('es');
                    expect(fixture.controller._reportError).not.toHaveBeenCalled();
                } finally {
                    document.removeEventListener('asbplayer-get-synced-language-data', listener);
                }
            }
        );

        it.each(['_syncData', '_syncDataArray'])(
            'reports failure of the first real track after an empty slot in %s',
            async (method) => {
                fixture.controller._reportError = jest.fn().mockResolvedValue(undefined);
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
                    expect(await fixture.controller[method]([empty, primary, empty])).toBe(false);
                    expect(fixture.loadSubtitles).not.toHaveBeenCalled();
                    expect(fixture.controller._reportError).toHaveBeenCalledWith(
                        expect.stringContaining('Track unavailable')
                    );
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
            fixture.controller._subtitlesForUrl = jest
                .fn()
                .mockReturnValueOnce(first)
                .mockResolvedValueOnce([{ name: 'New.vtt', base64: '' }]);
            const older = fixture.controller._syncData([track('asr', 'ja', 'Japanese')]);
            expect(await fixture.controller._syncData([track('creator', 'ja', 'Japanese')])).toBe(true);
            finish([{ name: 'Old.vtt', base64: '' }]);
            expect(await older).toBe(false);
            expect(fixture.loadSubtitles).toHaveBeenCalledTimes(1);
        });

        it('does not replace a failed primary track with the native track', async () => {
            fixture.controller._subtitlesForUrl = jest
                .fn()
                .mockResolvedValueOnce(undefined)
                .mockResolvedValueOnce([{ name: 'English.vtt', base64: '' }]);
            expect(await fixture.controller._syncData([track('1', 'es', 'Spanish'), track('2', 'en', 'English')])).toBe(
                false
            );
            expect(fixture.loadSubtitles).not.toHaveBeenCalled();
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
                    await fixture.controller._syncData([
                        track('1', 'es', 'Spanish'),
                        { ...track('2', 'en', 'English'), url: 'lazy' },
                    ])
                ).toBe(false);
                expect(fixture.loadSubtitles).not.toHaveBeenCalled();
            } finally {
                document.removeEventListener('asbplayer-get-synced-language-data', listener);
            }
        });

        it.each(['_syncData', '_syncDataArray'])('accepts Netflix query-only changes during %s', async (method) => {
            const originalUrl = window.location.href;
            fixture.controller._syncedData = { sourceUrl: originalUrl, basename: 'Show' };
            const originalFetch = global.fetch;
            global.fetch = jest.fn(async () => {
                window.history.replaceState({}, '', '/watch/111?trackId=new');
                return { ok: true, arrayBuffer: async () => new Uint8Array([87]).buffer } as Response;
            });
            try {
                expect(await fixture.controller[method]([{ ...track('1', 'es', 'Spanish'), name: 'Spanish' }])).toBe(
                    true
                );
                expect(fixture.loadSubtitles).toHaveBeenCalledTimes(1);
            } finally {
                global.fetch = originalFetch;
                window.history.replaceState({}, '', originalUrl);
            }
        });

        it('accepts a current Netflix player whose id differs from the watch URL', async () => {
            fixture.controller._syncedDataRequestId = 'current';
            fixture.controller._buildModel = jest.fn().mockResolvedValue({});
            await fixture.controller._setSyncedData({
                requestId: 'current',
                sourceUrl: window.location.href,
                episodeId: 'netflix:playable-not-url-id',
                basename: 'Show',
                subtitles: [track('2', 'es', 'Spanish')],
            });
            expect(fixture.loadSubtitles).toHaveBeenCalledTimes(1);
        });

        it('ignores a superseded request even when its URL matches', async () => {
            fixture.controller._syncedDataRequestId = 'new';
            fixture.controller._scheduleEpisodeSyncRetry = jest.fn();
            await fixture.controller._setSyncedData({
                requestId: 'old',
                sourceUrl: window.location.href,
                basename: 'Old',
                subtitles: [track('2', 'es', 'Spanish')],
            });
            expect(fixture.loadSubtitles).not.toHaveBeenCalled();
            expect(fixture.controller._syncedData).toBeUndefined();
            expect(fixture.controller._scheduleEpisodeSyncRetry).not.toHaveBeenCalled();
        });

        it('rejects a response after navigation using the captured URL, not the player id', async () => {
            fixture.controller._syncedDataRequestId = 'current';
            fixture.controller._scheduleEpisodeSyncRetry = jest.fn();
            await fixture.controller._setSyncedData({
                requestId: 'current',
                sourceUrl: new URL('/watch/222', window.location.href).href,
                basename: 'Old',
                subtitles: [track('2', 'es', 'Spanish')],
            });
            expect(fixture.loadSubtitles).not.toHaveBeenCalled();
            expect(fixture.controller._scheduleEpisodeSyncRetry).toHaveBeenCalledTimes(1);
        });

        it.each(['_syncData', '_syncDataArray'])('rejects navigation during %s downloads', async (method) => {
            const originalUrl = window.location.href;
            fixture.controller._syncedData = { sourceUrl: originalUrl, basename: 'Show', subtitles: [] };
            (globalThis.fetch as jest.Mock).mockImplementation(async () => {
                window.history.replaceState({}, '', '/next');
                return { ok: true, arrayBuffer: async () => new ArrayBuffer(0) };
            });
            try {
                expect(await fixture.controller[method]([{ ...track('2', 'es', 'Spanish'), name: 'Spanish' }])).toBe(
                    false
                );
                expect(fixture.loadSubtitles).not.toHaveBeenCalled();
            } finally {
                window.history.replaceState({}, '', originalUrl);
            }
        });

        it.each(['_syncData', '_syncDataArray'])(
            'does not let an older %s download overwrite a newer request on the same URL',
            async (method) => {
                fixture.controller._syncedDataRequestId = 'old';
                fixture.controller._syncedData = { requestId: 'old', sourceUrl: window.location.href, basename: 'Old' };
                (globalThis.fetch as jest.Mock).mockImplementation(async () => {
                    fixture.controller._syncedDataRequestId = 'new';
                    return { ok: true, arrayBuffer: async () => new ArrayBuffer(0) };
                });
                expect(await fixture.controller[method]([{ ...track('2', 'es', 'Spanish'), name: 'Spanish' }])).toBe(
                    false
                );
                expect(fixture.loadSubtitles).not.toHaveBeenCalled();
            }
        );

        it.each(['_syncData', '_syncDataArray'])(
            'suppresses a fetch error from a superseded %s request',
            async (method) => {
                fixture.controller._reportError = jest.fn();
                fixture.controller._syncedDataRequestId = 'old';
                fixture.controller._syncedData = { requestId: 'old', sourceUrl: window.location.href, basename: 'Old' };
                (globalThis.fetch as jest.Mock).mockImplementation(async () => {
                    fixture.controller._syncedDataRequestId = 'new';
                    throw new Error('Network request failed');
                });

                expect(await fixture.controller[method]([{ ...track('1', 'es', 'Spanish'), name: 'Spanish' }])).toBe(
                    false
                );
                expect(fixture.loadSubtitles).not.toHaveBeenCalled();
                expect(fixture.controller._reportError).not.toHaveBeenCalled();
            }
        );

        it.each(['_syncData', '_syncDataArray'])(
            'suppresses a response body error after navigation during %s',
            async (method) => {
                const originalUrl = window.location.href;
                fixture.controller._reportError = jest.fn();
                fixture.controller._syncedData = { sourceUrl: originalUrl, basename: 'Old' };
                (globalThis.fetch as jest.Mock).mockResolvedValue({
                    ok: true,
                    arrayBuffer: async () => {
                        window.history.replaceState({}, '', '/watch/222');
                        throw new Error('Response body failed');
                    },
                });

                try {
                    expect(
                        await fixture.controller[method]([{ ...track('1', 'es', 'Spanish'), name: 'Spanish' }])
                    ).toBe(false);
                    expect(fixture.loadSubtitles).not.toHaveBeenCalled();
                    expect(fixture.controller._reportError).not.toHaveBeenCalled();
                } finally {
                    window.history.replaceState({}, '', originalUrl);
                }
            }
        );

        it.each(['_syncData', '_syncDataArray'])(
            'stops before requesting an optional track after a superseded %s download',
            async (method) => {
                fixture.controller._syncedDataRequestId = 'old';
                fixture.controller._syncedData = { requestId: 'old', sourceUrl: window.location.href, basename: 'Old' };
                (globalThis.fetch as jest.Mock).mockImplementationOnce(async () => {
                    fixture.controller._syncedDataRequestId = 'new';
                    return { ok: true, arrayBuffer: async () => new ArrayBuffer(0) };
                });

                expect(
                    await fixture.controller[method]([
                        { ...track('1', 'es', 'Spanish'), name: 'Spanish' },
                        { ...track('2', 'en', 'English'), name: 'English' },
                    ])
                ).toBe(false);
                expect(globalThis.fetch).toHaveBeenCalledTimes(1);
                expect(fixture.loadSubtitles).not.toHaveBeenCalled();
            }
        );

        it.each([true, false])('remembers picker choices only after a current load (current: %s)', async (current) => {
            fixture.controller._hideAndResume = jest.fn();
            fixture.controller._syncedDataRequestId = 'old';
            fixture.controller._syncedData = { requestId: 'old', sourceUrl: window.location.href, basename: 'Old' };
            fixture.loadSubtitles.mockImplementation(
                async (_files, _flatten, _id, _language, isCurrent: () => boolean) => {
                    expect(fixture.settingsSet).not.toHaveBeenCalled();
                    if (!current) fixture.controller._syncedDataRequestId = 'new';
                    return isCurrent();
                }
            );
            const onMessage = jest.fn();
            const frame = {
                ...fakeFrame,
                bind: jest.fn().mockResolvedValue(true),
                client: jest.fn().mockResolvedValue({ onMessage }),
                show: jest.fn(),
            };
            fixture.controller._frame = frame;
            await fixture.controller._client();

            await onMessage.mock.calls[0][0]({
                command: 'confirm',
                shouldRememberTrackChoices: true,
                data: [{ ...track('1', 'es', 'Spanish'), name: 'Spanish' }],
            });

            if (current) {
                expect(fixture.settingsSet).toHaveBeenCalledWith({
                    streamingLastLanguagesSynced: { [window.location.hostname]: ['es'] },
                });
                expect(fixture.controller._hideAndResume).toHaveBeenCalledTimes(1);
            } else {
                expect(fixture.settingsSet).not.toHaveBeenCalled();
                expect(fixture.controller._hideAndResume).not.toHaveBeenCalled();
            }
        });

        it('correlates both lazy responses but only applies the latest player selection', async () => {
            fixture.controller._syncedData = {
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
                const first = fixture.controller._syncData([{ ...track('2', 'es', 'Spanish'), url: 'lazy' }]);
                const second = fixture.controller._syncData([{ ...track('1', 'en', 'English'), url: 'lazy' }]);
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
                expect(fixture.loadSubtitles).toHaveBeenCalledTimes(1);
                expect(fixture.loadSubtitles.mock.calls[0][3]).toBe('en');
                expect(globalThis.fetch).toHaveBeenCalledWith('https://sub/es.vtt');
                expect(globalThis.fetch).toHaveBeenCalledWith('https://sub/en.vtt');
            } finally {
                document.removeEventListener('asbplayer-get-synced-language-data', listener);
            }
        });

        it('never reports a stale lazy download as successful or loads empty subtitles', async () => {
            fixture.controller._syncedData = {
                episodeId: 'netflix:old',
                sourceUrl: window.location.href,
                basename: 'Show',
            };
            const listener = (e: Event) =>
                document.dispatchEvent(
                    new CustomEvent('asbplayer-synced-language-data', {
                        detail: { requestId: (e as CustomEvent).detail.requestId, stale: true },
                    })
                );
            document.addEventListener('asbplayer-get-synced-language-data', listener);
            try {
                expect(await fixture.controller._syncData([{ ...track('2', 'es', 'Spanish'), url: 'lazy' }])).toBe(
                    false
                );
                expect(fixture.loadSubtitles).not.toHaveBeenCalled();
            } finally {
                document.removeEventListener('asbplayer-get-synced-language-data', listener);
            }
        });

        it('times out an unanswered lazy request and removes its listener', async () => {
            jest.useFakeTimers();
            const removed = jest.spyOn(document, 'removeEventListener');
            fixture.controller._reportError = jest.fn().mockResolvedValue(undefined);
            try {
                const pending = fixture.controller._syncData([{ ...track('2', 'es', 'Spanish'), url: 'lazy' }]);
                await jest.advanceTimersByTimeAsync(20000);
                expect(await pending).toBe(false);
                expect(fixture.controller._reportError).toHaveBeenCalledWith(expect.stringContaining('Timed out'));
                expect(removed).toHaveBeenCalledWith('asbplayer-synced-language-data', expect.any(Function), false);
                expect(fixture.loadSubtitles).not.toHaveBeenCalled();
            } finally {
                removed.mockRestore();
                jest.useRealTimers();
            }
        });

        it('threads the selected episode through the picker confirm download path', async () => {
            fixture.controller._syncedData = { episodeId: 'netflix:111', subtitles: [] };
            fixture.controller._subtitlesForUrl = jest.fn().mockResolvedValue([]);

            await fixture.controller._syncDataArray([
                {
                    name: 'Spanish',
                    language: 'es',
                    extension: 'vtt',
                    url: 'lazy',
                },
            ]);

            expect(fixture.controller._subtitlesForUrl).toHaveBeenCalledWith(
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
            fixture.controller._dispatchSyncedDataRequest = jest.fn().mockResolvedValue(undefined);

            try {
                for (let attempt = 0; attempt < 4; attempt++) {
                    await fixture.controller._setSyncedData({ sourceUrl: window.location.href + 'stale', stale: true });
                    await jest.advanceTimersByTimeAsync(500);
                }

                expect(fixture.controller._dispatchSyncedDataRequest).toHaveBeenCalledTimes(3);
            } finally {
                jest.useRealTimers();
            }
        });

        it('does not remember an auto-loaded language when the page changed during download', async () => {
            fixture.controller._syncedData = {
                basename: 'Show',
                subtitles: [track('2', 'es', 'Spanish')],
            };
            fixture.controller._syncData = jest.fn().mockResolvedValue(false);

            expect(await fixture.controller._trySaviAutoLoad()).toBe(false);
            expect(fixture.settingsSet).not.toHaveBeenCalled();
        });
    });
});
