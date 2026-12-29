import { personalStats, localStatsDay } from './personal-stats';
const original = globalThis.fetch;
afterEach(() => {
    globalThis.fetch = original;
});
const stats = { ...localStatsDay(), lang: 'ja', known: null, saved: 7, due: 1, measuredMs: 90000 };
const response = () => ({ ok: true, json: async () => stats }) as Response;
const ticket = async () => 'synthetic';
it.each([
    [2026, 8, 6], // Skipped midnight in Santiago
    [2021, 9, 29], // Repeated midnight in Amman
    [2026, 2, 8],
    [2026, 10, 1],
])('derives each boundary independently for new Date(%i, %i, %i)', (year, month, day) => {
    const bounds = localStatsDay(new Date(year, month, day, 12));
    expect(bounds.fromMs).toBe(new Date(year, month, day).getTime());
    expect(bounds.toMs).toBe(new Date(year, month, day + 1).getTime());
    expect(localStatsDay(new Date(bounds.toMs)).fromMs).toBe(bounds.toMs);
});

it('queries one local calendar day and keeps saved, known and due independent', async () => {
    const request = jest.fn(async () => response());
    globalThis.fetch = request;
    const r = await personalStats(
        'http://localhost',
        async () => ({ owner: 'a', language: 'ja-JP' }),
        ticket,
        new AbortController().signal
    );
    expect(r).toEqual(stats);
    expect(request).toHaveBeenCalledWith(
        expect.stringContaining('?lang=ja&fromMs=' + stats.fromMs + '&toMs=' + stats.toMs),
        expect.anything()
    );
});
it.each(['owner', 'language'])('drops a stale response on a changed %s', async (key) => {
    const current = { owner: 'a', language: 'ja' };
    globalThis.fetch = async () => {
        Object.assign(current, { [key]: 'es' });
        return response();
    };
    await expect(
        personalStats('http://localhost', async () => current, ticket, new AbortController().signal)
    ).rejects.toThrow('Refresh');
});
it('does not make requests after sign-out', async () => {
    const request = jest.fn();
    globalThis.fetch = request;
    await expect(
        personalStats('http://localhost', async () => ({ language: 'ja' }), ticket, new AbortController().signal)
    ).rejects.toThrow('Sign in');
    expect(request).not.toHaveBeenCalled();
});

it('uses the new account default when there is no language setting', async () => {
    const request = jest.fn(async (url: RequestInfo | URL) =>
        String(url).endsWith('/v2/settings')
            ? ({ ok: true, json: async () => ({ settings: {} }) } as Response)
            : response()
    );
    globalThis.fetch = request;
    const data = await personalStats(
        'http://localhost',
        async () => ({ owner: 'b' }),
        ticket,
        new AbortController().signal
    );
    expect(data.lang).toBe('ja');
    expect(request).toHaveBeenCalledTimes(2);
    expect(request.mock.calls[0][0]).toBe('http://localhost/v2/settings');
});
it('discards language loaded after another account signs in', async () => {
    let owner = 'a';
    const request = jest.fn(async () => {
        owner = 'b';
        return { ok: true, json: async () => ({ settings: { targetLanguage: { value: 'es' } } }) } as Response;
    });
    globalThis.fetch = request;
    await expect(
        personalStats('http://localhost', async () => ({ owner }), ticket, new AbortController().signal)
    ).rejects.toThrow('Refresh');
    expect(request).toHaveBeenCalledTimes(1);
});
