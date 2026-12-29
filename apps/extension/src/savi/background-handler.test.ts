jest.mock('./account', () => ({
    currentAccessToken: jest.fn(),
    daemonCredentials: jest.fn(),
    storedAccount: jest.fn(),
}));
jest.mock('./capture/daemon-client', () => ({
    ...jest.requireActual('./capture/daemon-client'),
    postWatchedLine: jest.fn(),
}));
import { currentAccessToken, daemonCredentials, storedAccount } from './account';
import { SaviWatchInterest } from './watch-review/watch-interest';
import { postWatchedLine, SaviDaemonHttpError } from './capture/daemon-client';
// Direct coverage of SaviCommandHandler._warmProjections (SV-40 bind-time warm
// follow-up). The finding this closes: cloud-client.ts's warmProjections never
// checked response.ok, so a 401 (expired JWT), 404 (a cloud predating the
// route) or 500 all resolved as silent success — and this handler's own
// try/catch then always answered { ok: true } regardless of what actually
// happened, with nothing logged anywhere. Fixing cloud-client.ts to throw on a
// non-2xx response is only a real fix if this handler still (a) never lets
// that throw escape past it, and (b) stops claiming success once it does.
//
// cloud-client.ts is virtually mocked rather than imported for real: it reads
// import.meta.env (a Vite/WXT build-time construct) at module scope, which
// ts-jest cannot parse — so no test file can import it, or anything that
// imports it, without replacing it entirely first. That is also why no
// cloud-client.test.ts exists: the module cannot be loaded under Jest at all.
jest.mock('./cloud-client', () => ({
    DEFAULT_GLOSS_THRESHOLD: 0.8,
    glossThreshold: jest.fn(),
    resolveCloudBase: jest.fn((u: string) => u),
    glossLine: jest.fn(),
    translate: jest.fn(),
    wordBuckets: jest.fn(),
    wordsProficiency: jest.fn(),
    warmProjections: jest.fn(),
}));

import SaviCommandHandler from './background-handler';
import { warmProjections as mockWarmProjections, translate as mockTranslate } from './cloud-client';

describe('subtitle study across the video and background', () => {
    const fetchOriginal = globalThis.fetch;
    afterEach(() => {
        globalThis.fetch = fetchOriginal;
        delete (globalThis as any).browser;
    });
    it('passes the exact occurrence to the local explanation route', async () => {
        const handler = new SaviCommandHandler({ get: async () => ({ saviAiSegmentation: true }) } as any) as any;
        jest.spyOn(handler, '_daemonConfig').mockResolvedValue({ baseUrl: 'http://127.0.0.1:25868', token: 'test' });
        jest.spyOn(handler, '_aiCredentialGap').mockResolvedValue(undefined);
        const fetchMock = jest.fn(async (_url: string, _init: RequestInit) => ({
            ok: true,
            json: async () => ({ explanation: 'The second word.' }),
        }));
        globalThis.fetch = fetchMock as any;
        const selection = { lang: 'ja', text: '😀明日も明日', term: '明日', reading: 'あす', offsetUtf16: 5 };
        const result = await handler._explain({ command: 'savi-explain-word', ...selection });
        expect(result.explanation).toBe('The second word.');
        expect(fetchMock.mock.calls[0][0]).toContain('/v2/explain');
        expect(JSON.parse(String(fetchMock.mock.calls[0][1].body))).toMatchObject(selection);
    });

    it.each(['confirmed', 'frame', 'language', 'account', 'closed', 'retimed', 'duplicate'] as const)(
        'guards admission with %s',
        async (scenario) => {
            let user = 'learner';
            const video = document.createElement('video');
            video.currentTime = 4;
            const play = jest.fn();
            const seek = jest.fn();
            const cue = { text: '今日も雨。', start: 3000, end: 5000, track: 0 };
            const handler = new SaviCommandHandler({ get: async () => ({ saviCloudUrl: 'http://127.0.0.1' }) } as any);
            const origin = scenario === 'frame' ? { frameId: 3 } : { documentId: 'fixture-tab' };
            const sender = { tab: { id: 9 }, ...origin };
            const send = jest.fn(async (message: any) => {
                if (message.command === 'savi-watch-interest-config') return { account: user };
                return new Promise((resolve) => {
                    handler.handle({ sender: 'savi-video', message }, sender as any, resolve);
                });
            });
            const player = new SaviWatchInterest({
                video,
                play,
                seek,
                send,
                subtitles: () => [cue],
                metadata: () => ({ episodeId: 'episode', title: 'Weather' }),
            });
            const confirm = jest.fn(async (_tab, cmd) => player.confirmStudy(cmd.message.actionId));
            (globalThis as any).browser = { tabs: { sendMessage: confirm } };
            (currentAccessToken as jest.Mock).mockResolvedValue('fixture');
            (storedAccount as jest.Mock).mockImplementation(async () => ({ userId: user, accessToken: 'fixture' }));
            const row = {
                lang: 'ja',
                episodeId: 'episode',
                episodeTitle: 'Weather',
                show: '',
                lineStartMs: 3000,
                lineEndMs: 5000,
                lineText: cue.text,
                focus: '雨',
                id: 'target',
                state: 'bookmark',
                bookmarked: false,
            };
            const request = jest.fn(async (_url: unknown, init?: RequestInit) => {
                if (init?.method === 'POST') {
                    if (scenario === 'language') player.start('es');
                    if (scenario === 'account') user = 'another';
                    if (scenario === 'closed') player.stop();
                    if (scenario === 'retimed') cue.start += 500;
                }
                return {
                    ok: true,
                    json: async () => (init?.method === 'PUT' ? { ...row, state: 'scheduled' } : row),
                } as Response;
            });
            globalThis.fetch = request;
            try {
                player.start('ja');
                await Promise.resolve();
                await Promise.resolve();
                const study = player.studySelection(cue.text)!;
                expect(request).not.toHaveBeenCalled();
                const first = study.apply('雨', '', false, 'admit', 'one');
                const again = scenario === 'duplicate' ? study.apply('雨', '', false, 'admit', 'two') : first;
                const result = await Promise.all([first, again]);
                const admitted = scenario === 'confirmed' || scenario === 'duplicate' || scenario === 'frame';
                expect(result).toEqual(admitted ? ['learning', 'learning'] : ['changed', 'changed']);
                expect(request.mock.calls.map(([, init]) => init?.method)).toEqual(
                    admitted ? ['POST', 'PUT'] : ['POST']
                );
                expect(confirm).toHaveBeenCalledWith(
                    9,
                    {
                        sender: 'savi-extension-to-video',
                        message: { command: 'savi-confirm-study', actionId: 'one' },
                    },
                    origin
                );
                expect(
                    send.mock.calls.every(([m]) =>
                        ['savi-watch-interest-config', 'savi-study-subtitle'].includes(m.command)
                    )
                ).toBe(true);
                expect(video.currentTime).toBe(4);
                expect(play).not.toHaveBeenCalled();
                expect(seek).not.toHaveBeenCalled();
            } finally {
                player.stop();
            }
        }
    );
});

describe('native-language subtitle translation', () => {
    beforeEach(() => (mockTranslate as jest.Mock).mockReset());
    const handler = () =>
        new SaviCommandHandler({ get: async () => ({ saviCloudUrl: 'https://cloud.example' }) } as any);
    it('translates the full sentence into the requested native language with neighboring context', async () => {
        (mockTranslate as jest.Mock).mockResolvedValue({ text: 'It was a one-week trip.', provider: 'deepl' });
        const result = await (handler() as any)._subtitleTranslate({
            command: 'savi-subtitle-translate',
            text: '1週間の旅行でした。',
            sourceLang: 'ja',
            targetLang: 'de',
            context: 'スペインに行きました。',
        });
        expect(mockTranslate).toHaveBeenCalledWith(
            'https://cloud.example',
            '1週間の旅行でした。',
            'de',
            'ja',
            'スペインに行きました。'
        );
        expect(result.text).toBe('It was a one-week trip.');
    });
    it('rejects oversized input before calling the translation provider', async () => {
        expect(
            await (handler() as any)._subtitleTranslate({ text: 'a'.repeat(4001), sourceLang: 'ja', targetLang: 'en' })
        ).toEqual({});
        expect(mockTranslate).not.toHaveBeenCalled();
    });
    it('answers unavailable when the service fails rather than leaving the subtitle pending', async () => {
        (mockTranslate as jest.Mock).mockRejectedValue(Error('offline'));
        const reply = jest.fn();
        handler().handle(
            {
                sender: 'savi-video',
                message: { command: 'savi-subtitle-translate', text: '旅行', sourceLang: 'ja', targetLang: 'en' },
            },
            {} as any,
            reply
        );
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(reply).toHaveBeenCalledWith({});
    });
});

describe('SaviCommandHandler._warmProjections', () => {
    const settings = { get: async () => ({ saviCloudUrl: 'https://cloud.example' }) } as any;

    const warm = (handler: SaviCommandHandler) =>
        (handler as unknown as { _warmProjections: (m: unknown) => Promise<{ ok?: boolean }> })._warmProjections({
            command: 'savi-warm-projections',
            lang: 'es',
        });

    beforeEach(() => {
        (mockWarmProjections as jest.Mock).mockReset();
    });

    it('reports { ok: true } when the cloud call actually succeeds', async () => {
        (mockWarmProjections as jest.Mock).mockResolvedValueOnce(undefined);
        const handler = new SaviCommandHandler(settings);

        await expect(warm(handler)).resolves.toEqual({ ok: true });
    });

    it('swallows a non-ok warm response (now a thrown error) without throwing, and stops claiming ok:true', async () => {
        // Simulates the post-fix cloud-client.ts behaviour: a non-2xx response
        // throws instead of resolving silently. Before the fix this branch was
        // unreachable — a 401/404/500 looked identical to success from here.
        (mockWarmProjections as jest.Mock).mockRejectedValueOnce(new Error('cloud warm failed: HTTP 401'));
        const handler = new SaviCommandHandler(settings);

        await expect(warm(handler)).resolves.toEqual({});
    });

    it('the public handle() dispatch never throws or leaves sendResponse uncalled on failure', async () => {
        (mockWarmProjections as jest.Mock).mockRejectedValueOnce(new Error('cloud warm failed: HTTP 500'));
        const handler = new SaviCommandHandler(settings);
        const sendResponse = jest.fn();

        const command = { sender: 'savi-video', message: { command: 'savi-warm-projections', lang: 'es' } };
        expect(() => handler.handle(command, {} as any, sendResponse)).not.toThrow();

        // handle() returns synchronously (true, meaning "async response
        // coming"); sendResponse fires once the promise chain settles.
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(sendResponse).toHaveBeenCalledWith({});
    });
});

describe('Savi screenshot tab identity', () => {
    afterEach(() => {
        delete (globalThis as any).browser;
    });
    it('refuses an inactive sender tab', async () => {
        const capture = jest.fn();
        (globalThis as any).browser = {
            tabs: { get: async () => ({ active: false, windowId: 1 }), captureVisibleTab: capture },
        };
        const handler = new SaviCommandHandler({} as any);
        expect(await (handler as any)._captureFrame({ tab: { id: 5 } })).toEqual({});
        expect(capture).not.toHaveBeenCalled();
    });
    it('drops captured pixels if the active tab changed during capture', async () => {
        (globalThis as any).browser = {
            tabs: {
                get: async () => ({ active: true, windowId: 1 }),
                captureVisibleTab: async () => 'private-other-tab',
                query: async () => [{ id: 6 }],
            },
            windows: { get: async () => ({ focused: true }) },
        };
        const handler = new SaviCommandHandler({} as any);
        expect(await (handler as any)._captureFrame({ tab: { id: 5 } })).toEqual({});
    });
});

describe('watched-line daemon warning configuration', () => {
    let values: Record<string, any>;
    let token: string;
    let url: string;
    const send = (handler: SaviCommandHandler) =>
        (handler as any)._watchedLine({
            lang: 'ja',
            text: '猫',
            episodeId: 'netflix:1',
            lineStartMs: 1000,
            occurredAtMs: 1,
        });
    const handler = () =>
        new SaviCommandHandler({ get: async () => ({ saviDaemonUrl: url, saviDaemonToken: token }) } as any);
    beforeEach(() => {
        values = {};
        token = '';
        url = 'http://127.0.0.1:4030';
        (globalThis as any).browser = {
            storage: {
                local: {
                    get: jest.fn(async (key: string) => ({ [key]: values[key] })),
                    set: jest.fn(async (v: any) => Object.assign(values, v)),
                },
            },
        };
        (storedAccount as jest.Mock).mockResolvedValue({ userId: 'alice' });
        (daemonCredentials as jest.Mock).mockImplementation(async () => ({
            bearer: token || 'jwt',
            accountJwt: 'jwt',
        }));
        (postWatchedLine as jest.Mock).mockReset().mockRejectedValue(new TypeError('network failure'));
    });
    afterEach(() => {
        delete (globalThis as any).browser;
    });
    it('does not alarm for a signed-in default installation that never reached a daemon', async () => {
        expect(await send(handler())).toEqual({ ok: false, reason: 'not-configured' });
        expect(postWatchedLine).toHaveBeenCalled();
    });
    it('remembers a working JWT-only daemon across handler restarts, scoped to account and URL', async () => {
        (postWatchedLine as jest.Mock).mockResolvedValueOnce({});
        expect(await send(handler())).toEqual({ ok: true });
        expect(await send(handler())).toEqual({ ok: false, reason: 'unreachable' });
        (storedAccount as jest.Mock).mockResolvedValue({ userId: 'bob' });
        expect(await send(handler())).toEqual({ ok: false, reason: 'not-configured' });
    });
    it('still alarms for an explicitly configured LAN token or custom address', async () => {
        token = 'lan';
        expect(await send(handler())).toEqual({ ok: false, reason: 'unreachable' });
        token = '';
        url = 'http://desktop.local:4030';
        expect(await send(handler())).toEqual({ ok: false, reason: 'unreachable' });
    });
    it('does not mistake HTTP rejection for an unreachable daemon', async () => {
        (postWatchedLine as jest.Mock).mockRejectedValue(new SaviDaemonHttpError(401, 'Unauthorized'));
        expect(await send(handler())).toEqual({ ok: false, reason: 'rejected' });
    });
});

describe('watched-line daemon availability', () => {
    const message = { lang: 'ja', text: '猫', episodeId: 'episode', lineStartMs: 1200 };
    const handler = (saviDaemonToken = '', saviDaemonUrl = 'http://127.0.0.1:4030') =>
        new SaviCommandHandler({ get: async () => ({ saviDaemonToken, saviDaemonUrl }) } as any);
    const watched = (h: SaviCommandHandler) => (h as any)._watchedLine(message);
    beforeEach(() => {
        const values: Record<string, any> = {};
        (globalThis as any).browser = {
            storage: {
                local: {
                    get: jest.fn(async (key: string) => ({ [key]: values[key] })),
                    set: jest.fn(async (v: any) => Object.assign(values, v)),
                },
            },
        };
        jest.mocked(storedAccount).mockResolvedValue({ userId: 'alice' } as any);

        jest.mocked(daemonCredentials).mockImplementation(async (lanToken) => ({
            bearer: lanToken.trim() || 'account-jwt',
            accountJwt: 'account-jwt',
        }));
        jest.mocked(postWatchedLine).mockReset();
    });
    afterEach(() => {
        delete (globalThis as any).browser;
    });
    it('does not warn an extension-only user when the default daemon has never responded', async () => {
        jest.mocked(postWatchedLine).mockRejectedValue(new TypeError('Failed to fetch'));
        await expect(watched(handler())).resolves.toEqual({ ok: false, reason: 'not-configured' });
    });
    it('still supports a working JWT-only daemon and reports a later disconnect', async () => {
        const h = handler();
        jest.mocked(postWatchedLine).mockResolvedValueOnce(undefined).mockRejectedValueOnce(new TypeError('offline'));
        await expect(watched(h)).resolves.toEqual({ ok: true });
        await expect(watched(h)).resolves.toEqual({ ok: false, reason: 'unreachable' });
    });
    it.each([
        ['lan-token', 'http://127.0.0.1:4030'],
        ['', 'http://desktop.local:4030'],
    ])('warns on a configured daemon transport failure (%s, %s)', async (token, url) => {
        jest.mocked(postWatchedLine).mockRejectedValue(new TypeError('offline'));
        await expect(watched(handler(token, url))).resolves.toEqual({ ok: false, reason: 'unreachable' });
    });
    it('keeps HTTP rejection distinct even for JWT-only default connections', async () => {
        jest.mocked(postWatchedLine).mockRejectedValue(new SaviDaemonHttpError(401, 'unauthorized'));
        await expect(watched(handler())).resolves.toEqual({ ok: false, reason: 'rejected' });
    });
});
