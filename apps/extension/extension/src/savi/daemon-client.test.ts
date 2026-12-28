import {
    browserHintFromUserAgent,
    explainWord,
    mineHeardTarget,
    postPlaybackState,
    segmentLine,
} from './daemon-client';

describe('postPlaybackState openSegment', () => {
    const replyWith = (body: Record<string, unknown>) => {
        global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => body }) as any;
        return postPlaybackState({ baseUrl: 'http://127.0.0.1:4030', token: 't' }, { captureId: 'c', seq: 1, ops: [] });
    };

    it('preserves stale sequence information and validates the server cursor', async () => {
        expect(await replyWith({ ok: false, staleSeq: true, lastSeq: 800 })).toMatchObject({
            staleSeq: true,
            lastSeq: 800,
        });
        for (const lastSeq of [-1, 1.5, '800', Number.MAX_SAFE_INTEGER + 1]) {
            expect(((await replyWith({ staleSeq: true, lastSeq })) as any).lastSeq).toBeUndefined();
        }
    });

    it('reports the open segment id', async () => {
        expect((await replyWith({ ok: true, audio: 'recording', openSegment: 's7' })).openSegment).toBe('s7');
    });

    it('reports null when the daemon has NOTHING open', async () => {
        // This is the signal the controller acts on: our segment was closed
        // underneath us, so re-asserting it can never recover — only a fresh
        // segment at the live playhead will.
        expect((await replyWith({ ok: true, audio: 'recording', openSegment: null })).openSegment).toBeNull();
    });

    it('reports undefined when the daemon does not know the field at all', async () => {
        // A pre-0.44.4 daemon simply omits it. Collapsing that into `null`
        // would read as "your segment is closed" on EVERY keepalive, and the
        // controller would re-anchor every few seconds — shredding the capture
        // into fragments instead of protecting it.
        expect((await replyWith({ ok: true, audio: 'recording' })).openSegment).toBeUndefined();
    });
});

describe('browserHintFromUserAgent', () => {
    it('hints only DISTINGUISHABLE browsers', () => {
        expect(
            browserHintFromUserAgent(
                'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36 Edg/126.0.2592.87'
            )
        ).toBe('edge');
        expect(
            browserHintFromUserAgent(
                'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:127.0) Gecko/20100101 Firefox/127.0'
            )
        ).toBe('firefox');
        expect(
            browserHintFromUserAgent(
                'Mozilla/5.0 (Macintosh) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36 Vivaldi/6.8'
            )
        ).toBe('vivaldi');
    });

    it('never hints for the Chrome UA — Chromium forks (Brave, Arc) masquerade as Chrome, and a wrong narrow hint would miss their audio', () => {
        expect(
            browserHintFromUserAgent(
                'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36'
            )
        ).toBeUndefined();
        expect(browserHintFromUserAgent('')).toBeUndefined();
    });
});

describe('the credential split on the wire', () => {
    const lastFetchHeaders = () => (global.fetch as jest.Mock).mock.calls[0][1].headers as Record<string, string>;

    it('sends the bearer AND the account JWT in separate headers', async () => {
        global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true }) }) as any;
        await postPlaybackState(
            { baseUrl: 'http://127.0.0.1:4030', token: 'lan-token', accountJwt: 'jwt-1' },
            { captureId: 'c', seq: 1, ops: [] }
        );
        expect(lastFetchHeaders()['Authorization']).toBe('Bearer lan-token');
        expect(lastFetchHeaders()['X-Savi-Account']).toBe('jwt-1');
    });

    it('sends NO identity header when signed out — absence is the signal, not an empty value', async () => {
        global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true }) }) as any;
        await postPlaybackState(
            { baseUrl: 'http://127.0.0.1:4030', token: 'lan-token' },
            { captureId: 'c', seq: 1, ops: [] }
        );
        expect(lastFetchHeaders()['Authorization']).toBe('Bearer lan-token');
        expect('X-Savi-Account' in lastFetchHeaders()).toBe(false);
    });

    const local = { baseUrl: 'http://127.0.0.1:4030', token: 'lan-token', accountJwt: 'cloud-jwt' };
    const mine = {
        account: 'alice',
        episodeId: 'netflix:1',
        tmdb: 1,
        lineStartMs: 1000,
        occurredAtMs: 2000,
        lang: 'ja',
        lineText: '関与',
        surface: '関与',
        lemma: '関与',
        exportToAnki: false,
        eligible: true,
        autoMineToAnki: false,
    };

    it('sends the owner identity alongside the LAN bearer only in the headers', async () => {
        global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true }) }) as any;
        await mineHeardTarget(local, mine);
        expect(lastFetchHeaders()).toMatchObject({
            Authorization: 'Bearer lan-token',
            'X-Savi-Account': 'cloud-jwt',
        });
        expect(global.fetch).toHaveBeenCalledWith(
            'http://127.0.0.1:4030/v2/targets/mine',
            expect.objectContaining({ redirect: 'error', body: JSON.stringify(mine) })
        );
    });

    it('uses the owner JWT once when no LAN token is configured', async () => {
        global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true }) }) as any;
        await mineHeardTarget({ ...local, token: 'cloud-jwt' }, mine);
        expect(lastFetchHeaders()['Authorization']).toBe('Bearer cloud-jwt');
        expect('X-Savi-Account' in lastFetchHeaders()).toBe(false);
    });

    it('keeps signed-out mine requests off the wire', async () => {
        global.fetch = jest.fn();
        await expect(mineHeardTarget({ ...local, accountJwt: undefined }, mine)).rejects.toThrow();
        expect(global.fetch).not.toHaveBeenCalled();
    });

    it.each([
        'http://desktop.local:4030',
        'http://localhost.example.org',
        'https://user@example.org',
        'http://127.0.0.1:4030/?query=1',
        'file:///test',
    ])('refuses an unsafe owner destination %s', async (baseUrl) => {
        global.fetch = jest.fn();
        await expect(mineHeardTarget({ ...local, baseUrl }, mine)).rejects.toThrow();
        expect(global.fetch).not.toHaveBeenCalled();
    });

    it('does not probe other ports with owner credentials after a network error', async () => {
        global.fetch = jest.fn().mockRejectedValue(new TypeError('offline'));
        await expect(mineHeardTarget(local, mine)).rejects.toThrow('offline');
        expect(global.fetch).toHaveBeenCalledTimes(1);
    });

    it('reuses the working loopback port only for the same connection and session', async () => {
        const reply = { ok: true, json: async () => ({ ok: true }) };
        const mock = jest.fn().mockRejectedValueOnce(new TypeError('busy')).mockResolvedValue(reply);
        global.fetch = mock;
        await postPlaybackState(local, { captureId: 'c', seq: 1, ops: [] });
        expect(mock.mock.calls[2][0]).toBe('http://127.0.0.1:4350/v2/capture/playback-state');
        await mineHeardTarget({ ...local }, mine);
        expect(mock.mock.calls[3][0]).toBe('http://127.0.0.1:4350/v2/targets/mine');
        expect(mock.mock.calls[3][1]).toMatchObject({ redirect: 'error', credentials: 'omit' });
        mock.mockRejectedValueOnce(new TypeError('moved'));
        await expect(mineHeardTarget(local, mine)).rejects.toThrow('moved');
        await mineHeardTarget(local, mine);
        expect(mock.mock.calls.at(-1)?.[0]).toBe(local.baseUrl + '/v2/targets/mine');
        mock.mockRejectedValueOnce(new TypeError('busy'));
        await postPlaybackState(local, { captureId: 'c', seq: 2, ops: [] });
        for (const change of [{ token: 'new-lan' }, { accountJwt: 'other' }, { baseUrl: 'https://desktop.local' }]) {
            const config = { ...local, ...change };
            await mineHeardTarget(config, mine);
            expect(mock.mock.calls.at(-1)?.[0]).toBe(config.baseUrl + '/v2/targets/mine');
        }
    });

    it('does not trust a health response when the actual request fails', async () => {
        const mock = jest
            .fn()
            .mockRejectedValueOnce(new TypeError('busy'))
            .mockResolvedValueOnce({ ok: true })
            .mockRejectedValueOnce(new TypeError('offline'))
            .mockResolvedValue({ ok: true, json: async () => ({ ok: true }) });
        global.fetch = mock;
        await expect(postPlaybackState(local, { captureId: 'c', seq: 2, ops: [] })).rejects.toThrow();
        await mineHeardTarget(local, mine);
        expect(mock.mock.calls.at(-1)?.[0]).toBe(local.baseUrl + '/v2/targets/mine');
    });

    it('supports an explicitly configured HTTPS daemon', async () => {
        global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true }) }) as any;
        await mineHeardTarget({ ...local, baseUrl: 'https://desktop.local:4030/' }, mine);
        expect(global.fetch).toHaveBeenCalledWith(
            'https://desktop.local:4030/v2/targets/mine',
            expect.objectContaining({ redirect: 'error' })
        );
    });
});

describe('typed unavailable passthrough', () => {
    const config = { baseUrl: 'http://127.0.0.1:4030', token: 'lan-token' };
    const replyWith = (body: Record<string, unknown>) => {
        global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => body }) as any;
    };

    it('explainWord carries the daemon-named reason beside a null explanation', async () => {
        replyWith({ explanation: null, unavailable: 'accountMismatch' });
        expect(await explainWord(config, 'ja', '猫', '猫は寝る')).toEqual({
            explanation: null,
            unavailable: 'accountMismatch',
        });
    });

    it('explainWord reports no reason when there IS an explanation', async () => {
        replyWith({ explanation: 'It marks the topic here.', unavailable: 'provider' });
        expect(await explainWord(config, 'ja', 'は', '猫は寝る')).toEqual({
            explanation: 'It marks the topic here.',
            unavailable: undefined,
        });
    });

    it('drops reasons it does not recognize — a future daemon must degrade to the generic copy, not leak enum values into the UI', async () => {
        replyWith({ explanation: null, unavailable: 'somethingNew' });
        expect((await explainWord(config, 'ja', '猫', '猫は寝る')).unavailable).toBeUndefined();

        replyWith({ ai: false, tokens: [], unavailable: 'somethingNew' });
        expect((await segmentLine(config, 'ja', '猫は寝る')).unavailable).toBeUndefined();
    });

    it('segmentLine passes the reason through with the fallback tokens', async () => {
        replyWith({ ai: false, tokens: [{ text: '猫' }], unavailable: 'accountUnverified' });
        const result = await segmentLine(config, 'ja', '猫');
        expect(result.ai).toBe(false);
        expect(result.tokens).toEqual([{ text: '猫' }]);
        expect(result.unavailable).toBe('accountUnverified');
    });
});

// ── What survives the trip from the daemon to the toast ──────────────────
//
// `finishCapture` hand-copies four fields out of the response. Everything the
// daemon added later — `transcriptOnly`, `audioRequested`, `audioLost`,
// `condenseWarning` — was dropped here, silently, because dropping optional
// properties is not a type error. The controller's `finishNotice` reads those
// exact fields to decide whether an episode was SAVED or recorded nothing, so
// with them missing every finish took the "episode saved" branch no matter
// what happened. The unit tests for the wording passed throughout: they tested
// the function, not the pipe.
import { finishCapture } from './daemon-client';

describe('finishCapture', () => {
    const replyWith = (body: Record<string, unknown>) => {
        global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => body }) as any;
        return finishCapture({ baseUrl: 'http://127.0.0.1:4030', token: 't' }, 'c');
    };

    it('carries a normal finish through', async () => {
        const info = await replyWith({
            episodeId: 'Show/Ep',
            segmentsStitched: 12,
            totalLines: 461,
            keptDurationMs: 845000,
        });
        expect(info.episodeId).toBe('Show/Ep');
        expect(info.segmentsStitched).toBe(12);
        expect(info.totalLines).toBe(461);
        expect(info.keptDurationMs).toBe(845000);
    });

    it('carries the fields that decide whether it was a save at all', async () => {
        const info = await replyWith({ transcriptOnly: true, totalLines: 461, audioRequested: true });
        expect(info.transcriptOnly).toBe(true);
        expect(info.audioRequested).toBe(true);
    });

    it('carries the diagnostics the console is supposed to name', async () => {
        const info = await replyWith({
            transcriptOnly: true,
            totalLines: 461,
            audioRequested: true,
            audioLost: 'recorded 9 audio segment(s) and kept none',
        });
        expect(info.audioLost).toBe('recorded 9 audio segment(s) and kept none');
    });

    it('carries condenseWarning, which is the 42 KB-episode alarm', async () => {
        const info = await replyWith({
            episodeId: 'Show/Ep',
            totalLines: 461,
            keptDurationMs: 3450,
            condenseWarning: 'kept 3.4s of a 24 minute watch',
        });
        expect(info.condenseWarning).toBe('kept 3.4s of a 24 minute watch');
    });
});

it('times out a hung playback request without falling through to port discovery', async () => {
    jest.useFakeTimers();
    try {
        global.fetch = jest.fn(
            (_url, init) =>
                new Promise((_resolve, reject) => {
                    init!.signal!.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
                })
        ) as any;
        const pending = postPlaybackState(
            { baseUrl: 'http://127.0.0.1:4030', token: 't' },
            { captureId: 'c', seq: 1, ops: [] }
        );
        const rejected = expect(pending).rejects.toThrow('aborted');
        await jest.advanceTimersByTimeAsync(10_000);
        await rejected;
        expect(fetch).toHaveBeenCalledTimes(1);
        expect(jest.getTimerCount()).toBe(0);
    } finally {
        jest.useRealTimers();
    }
});
