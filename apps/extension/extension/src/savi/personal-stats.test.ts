import { personalStats, localStatsDay } from './personal-stats';
const original = globalThis.fetch;
afterEach(() => {
    globalThis.fetch = original;
});
const stats = { ...localStatsDay(), lang: 'ja', known: null, saved: 7, due: 1, measuredMs: 90000 };
const response = () => ({ ok: true, json: async () => stats }) as Response;
const ticket = async () => 'synthetic';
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
