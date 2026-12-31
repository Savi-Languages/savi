import { prepareTargets, drainTargetFeedback, drainTargetMines, queueTargetMines, targetCloud } from './target-service';
import { storedAccount, currentAccessToken } from '../account';
import { mineHeardTarget, SaviDaemonHttpError } from '../capture/daemon-client';
jest.mock('../account', () => ({ storedAccount: jest.fn(), currentAccessToken: jest.fn() }));
jest.mock('../cloud-client', () => ({ resolveCloudBase: (url: string) => url || 'https://test.invalid' }));
jest.mock('../capture/daemon-client', () => ({
    ...jest.requireActual('../capture/daemon-client'),
    mineHeardTarget: jest.fn(),
}));
const config = { baseUrl: 'http://127.0.0.1:4030', token: 'lan', accountJwt: 'token' };
let data: Record<string, any>;
beforeEach(() => {
    jest.resetAllMocks();
    data = {};
    Object.defineProperty(global, 'crypto', { configurable: true, value: require('crypto').webcrypto });
    (global as any).TextEncoder = require('util').TextEncoder;
    (storedAccount as jest.Mock).mockResolvedValue({ userId: 'alice', accessToken: 'token' });
    (currentAccessToken as jest.Mock).mockResolvedValue('token');
    const listeners = new Set<(changes: Record<string, unknown>, area: string) => void>();
    const storage = {
        get: jest.fn(async (key: string | null) => (key === null ? { ...data } : { [key]: data[key] })),
        set: jest.fn(async (values: any) => {
            const changes = Object.fromEntries(
                Object.entries(values).map(([key, newValue]) => [key, { oldValue: data[key], newValue }])
            );
            Object.assign(data, values);
            listeners.forEach((listener) => listener(changes, 'local'));
        }),
        remove: jest.fn(async (key: string) => {
            delete data[key];
        }),
    };
    (global as any).browser = {
        storage: {
            local: storage,
            session: { get: async () => ({}), set: async () => {} },
            onChanged: {
                addListener: (listener: (changes: Record<string, unknown>, area: string) => void) =>
                    listeners.add(listener),
                removeListener: (listener: (changes: Record<string, unknown>, area: string) => void) =>
                    listeners.delete(listener),
            },
        },
    };
});
const action = { id: 'dismissal', kind: 'target_dismissed_known', lang: 'ja', lemma: '関与', source: 'episode:1:S1E1' };
it('preserves conflict codes and handles non-JSON conflict responses', async () => {
    const cloud = await targetCloud('');
    (global as any).fetch = jest
        .fn()
        .mockResolvedValueOnce({ status: 409, ok: false, json: async () => ({ code: 'watch_already_known' }) })
        .mockResolvedValueOnce({ status: 409, ok: false, json: jest.fn().mockRejectedValue(new Error('invalid')) });
    const admit = () => cloud.request('/v2/watch-review/test', 'PUT', { rating: 'admit' });
    await expect(admit()).rejects.toMatchObject({ status: 409, code: 'watch_already_known' });
    await expect(admit()).rejects.toMatchObject({ status: 409 });
});

it('keeps a dismissal hidden when its outbox entry drains during a stale target response', async () => {
    data['saviTargetFeedback:dismissal'] = { base: 'https://test.invalid', account: 'alice', action };
    const identity = { mediaType: 'tv', tmdbId: 1, season: 1, episode: 1, title: 'Dark' };
    browser.storage.session.get = jest.fn().mockResolvedValue({});
    (global as any).fetch = jest.fn(async (url: string) => {
        let value: any = {};
        if (url.endsWith('/v2/settings')) value = { settings: {} };
        else if (url.includes('/v2/shows/search')) value = { results: [{ id: 1, name: 'Dark' }] };
        else if (url.includes('/targets?')) {
            delete data['saviTargetFeedback:dismissal'];
            value = { targets: [{ lemma: '関与' }, { lemma: '証拠' }] };
        }
        return { ok: true, json: async () => value };
    });
    browser.storage.session.get = jest.fn(async (key: any) => ({ [key]: { account: 'alice', identity } }));
    const result = await prepareTargets('', { episodeId: 'netflix:1', title: 'S1:E1', lang: 'ja' });
    expect(result?.targets.map((t) => t.lemma)).toEqual(['証拠']);
});
it('isolates target feedback failures so one row cannot poison the outbox', async () => {
    const feedback = (id: string, occurredAtMs: number) => ({ ...action, id, occurredAtMs });
    data['saviTargetFeedback:permanent'] = {
        base: 'https://test.invalid',
        account: 'alice',
        action: feedback('permanent', 1),
    };
    data['saviTargetFeedback:retryable'] = {
        base: 'https://test.invalid',
        account: 'alice',
        action: feedback('retryable', 2),
    };
    data['saviTargetFeedback:delivered'] = {
        base: 'https://test.invalid',
        account: 'alice',
        action: feedback('delivered', 3),
    };
    (global as any).fetch = jest.fn(async (_url: string, init: RequestInit) => {
        const id = JSON.parse(String(init.body)).actions[0].id;
        const status = id === 'permanent' ? 422 : id === 'retryable' ? 500 : 200;
        return { ok: status === 200, status, json: async () => ({}) };
    });

    await drainTargetFeedback('');

    expect((global as any).fetch).toHaveBeenCalledTimes(3);
    expect(data['saviTargetFeedback:permanent']).toBeUndefined();
    expect(data['saviTargetFeedback:delivered']).toBeUndefined();
    expect(data['saviTargetFeedback:retryable']).toBeDefined();
});
const mine = (lemma: string) => ({
    account: 'alice',
    episodeId: 'netflix:1',
    tmdb: 1,
    lineStartMs: 1000,
    occurredAtMs: 2000,
    lang: 'ja',
    lineText: lemma,
    surface: lemma,
    lemma,
    exportToAnki: false,
});
it('deduplicates enqueue and lets later lines progress past a retryable failure', async () => {
    await Promise.all([
        queueTargetMines('', 'alice', [mine('関与')]),
        queueTargetMines('', 'alice', [mine('関与'), mine('証拠')]),
    ]);
    expect(Object.keys(data)).toHaveLength(2);
    (mineHeardTarget as jest.Mock)
        .mockRejectedValueOnce(new Error('heard event not yet available'))
        .mockResolvedValueOnce({ ok: true });
    (global as any).fetch = jest.fn(async (url: string) => ({
        ok: true,
        json: async () => ({ account: 'alice', eligible: [url && '証拠'], autoMineToAnki: true }),
    }));
    await drainTargetMines('', async () => config);
    expect(mineHeardTarget).toHaveBeenCalledTimes(2);
    expect(mineHeardTarget).toHaveBeenCalledWith(
        config,
        expect.objectContaining({ eligible: true, autoMineToAnki: true })
    );
    expect(Object.values(data).filter((v) => v.done)).toHaveLength(1);
    expect(Object.values(data).filter((v) => v.payload)).toHaveLength(1);
    const retry = Object.values(data).find((v) => v.payload) as any;
    expect(retry.attempts).toBe(1);
    expect(retry.retryAt).toBeGreaterThan(Date.now());
});

it('honors target-mine backoff before making another cloud eligibility request', async () => {
    await queueTargetMines('', 'alice', [mine('関与')]);
    const key = Object.keys(data).find((candidate) => candidate.startsWith('saviTargetMine:'))!;
    data[key].attempts = 1;
    data[key].retryAt = Date.now() + 60_000;
    (global as any).fetch = jest.fn(async () => {
        throw new Error('must not retry during backoff');
    });

    await drainTargetMines('', async () => config);

    expect((global as any).fetch).not.toHaveBeenCalled();
    expect(mineHeardTarget).not.toHaveBeenCalled();
    expect(data[key].payload).toBeDefined();
});

it.each([400, 409])('drops a permanently invalid target mine after daemon HTTP %s', async (status) => {
    await queueTargetMines('', 'alice', [mine('関与')]);
    (global as any).fetch = jest.fn(async () => ({
        ok: true,
        json: async () => ({ account: 'alice', eligible: ['関与'], autoMineToAnki: false }),
    }));
    (mineHeardTarget as jest.Mock).mockRejectedValue(new SaviDaemonHttpError(status, `daemon ${status}`));

    await drainTargetMines('', async () => config);

    expect(Object.keys(data).filter((key) => key.startsWith('saviTargetMine:'))).toHaveLength(0);
});

it('rechecks consent on due Anki retries but not during backoff', async () => {
    await queueTargetMines('', 'alice', [{ ...mine('関与'), exportToAnki: true }]);
    (global as any).fetch = jest.fn(async () => ({
        ok: true,
        json: async () => ({ account: 'alice', eligible: ['関与'], autoMineToAnki: true }),
    }));
    (mineHeardTarget as jest.Mock).mockResolvedValueOnce({ ok: true, ankiPending: true });

    await drainTargetMines('', async () => config);
    const key = Object.keys(data).find((candidate) => candidate.startsWith('saviTargetMine:'))!;
    expect(data[key].decision).toEqual({ eligible: true, autoMineToAnki: true });
    expect(data[key].retryAt).toBeGreaterThan(Date.now());

    data[key].retryAt = Date.now() - 1;
    (global as any).fetch.mockClear().mockResolvedValue({
        ok: true,
        json: async () => ({ account: 'alice', eligible: ['関与'], autoMineToAnki: false }),
    });
    (mineHeardTarget as jest.Mock).mockResolvedValueOnce({ ok: true });
    await drainTargetMines('', async () => config);

    expect((global as any).fetch).toHaveBeenCalledTimes(1);
    expect(mineHeardTarget).toHaveBeenLastCalledWith(
        expect.anything(),
        expect.objectContaining({ autoMineToAnki: false })
    );
    expect(Object.values(data).filter((value) => value.done)).toHaveLength(1);
});

it('caps repeated transient mine attempts and discards the sensitive payload', async () => {
    await queueTargetMines('', 'alice', [mine('関与')]);
    (global as any).fetch = jest.fn(async () => ({
        ok: true,
        json: async () => ({ account: 'alice', eligible: ['関与'], autoMineToAnki: false }),
    }));
    (mineHeardTarget as jest.Mock).mockRejectedValue(new Error('daemon offline'));
    const key = Object.keys(data).find((candidate) => candidate.startsWith('saviTargetMine:'))!;

    for (let attempt = 0; attempt < 12; attempt += 1) {
        if (data[key]?.retryAt) data[key].retryAt = Date.now() - 1;
        await drainTargetMines('', async () => config);
    }

    expect(data[key]).toEqual(
        expect.objectContaining({ base: 'https://test.invalid', account: 'alice', exhausted: true })
    );
    expect(data[key].payload).toBeUndefined();
    const calls = (global as any).fetch.mock.calls.length;
    await drainTargetMines('', async () => config);
    expect((global as any).fetch).toHaveBeenCalledTimes(calls);
});
it('checks new local dismissals for each queued line and never delivers another account', async () => {
    await queueTargetMines('', 'alice', [mine('証拠'), mine('関与')]);
    data['saviTargetMine:other'] = {
        base: 'https://test.invalid',
        account: 'bob',
        payload: { ...mine('秘密'), account: 'bob' },
    };
    (mineHeardTarget as jest.Mock).mockImplementation(async () => {
        await browser.storage.local.set({
            'saviTargetFeedback:dismissal': { base: 'https://test.invalid', account: 'alice', action },
        });
        return { ok: true };
    });
    (global as any).fetch = jest.fn(async () => ({
        ok: true,
        json: async () => ({ account: 'alice', eligible: ['証拠', '関与'], autoMineToAnki: false }),
    }));
    await drainTargetMines('', async () => config);
    expect(mineHeardTarget).toHaveBeenCalledTimes(1);
    expect(data['saviTargetMine:other'].payload.account).toBe('bob');
});

it('keeps a mine queued when the cloud eligibility response belongs to another account', async () => {
    await queueTargetMines('', 'alice', [mine('関与')]);
    (global as any).fetch = jest.fn(async () => ({
        ok: true,
        json: async () => ({ account: 'bob', eligible: ['関与'], autoMineToAnki: true }),
    }));
    await drainTargetMines('', async () => config);
    expect(mineHeardTarget).not.toHaveBeenCalled();
    expect(Object.values(data).filter((v) => v.payload)).toHaveLength(1);
});

it('never drains a target mine into a different configured backend', async () => {
    await queueTargetMines('https://one.invalid', 'alice', [mine('関与')]);
    await drainTargetMines('https://two.invalid', async () => config);
    expect(mineHeardTarget).not.toHaveBeenCalled();

    (global as any).fetch = jest.fn(async () => ({
        ok: true,
        json: async () => ({ account: 'alice', eligible: ['関与'], autoMineToAnki: false }),
    }));
    (mineHeardTarget as jest.Mock).mockResolvedValue({ ok: true });
    await drainTargetMines('https://one.invalid', async () => config);
    expect(mineHeardTarget).toHaveBeenCalledTimes(1);
});

it('uses the UI filesystem-safe capture mapping before attempting metadata resolution', async () => {
    const source = 'capture:netflix_123';
    const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(source))))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('')
        .slice(0, 48);
    const identity = { mediaType: 'tv', tmdbId: 99, season: 2, episode: 3, title: 'Corrected show' };
    (global as any).fetch = jest.fn(async (url: string) => ({
        ok: true,
        json: async () =>
            url.endsWith('/v2/settings')
                ? { settings: { mediaIdentity: { value: { [hash]: { schema: 1, source, identity } } } } }
                : { targets: [] },
    }));
    const result = await prepareTargets('', { episodeId: 'netflix:123', title: 'Unresolvable title', lang: 'ja' });
    expect(result?.identity).toEqual(identity);
    expect((global as any).fetch.mock.calls.map((c: any) => c[0])).toEqual([
        'https://test.invalid/v2/settings',
        'https://test.invalid/v2/episodes/99/2/3/targets?lang=ja',
    ]);
});

it('backs off target feedback failures without hiding the pending dismissal', async () => {
    data['saviTargetFeedback:dismissal'] = { base: 'https://test.invalid', account: 'alice', action };
    (global as any).fetch = jest.fn(async () => ({ ok: false, status: 500 }));
    await drainTargetFeedback('');
    await drainTargetFeedback('');
    expect((global as any).fetch).toHaveBeenCalledTimes(1);
    expect(data['saviTargetFeedback:dismissal'].action).toEqual(action);
    expect(data['saviTargetFeedback:dismissal'].retryAt).toBeGreaterThan(Date.now());
});

it('keeps Anki exports retryable after an episode and still caps the total retry window', async () => {
    let now = Date.now();
    const start = now;
    const clock = jest.spyOn(Date, 'now').mockImplementation(() => now);
    try {
        await queueTargetMines('', 'alice', [{ ...mine('関与'), exportToAnki: true }]);
        (global as any).fetch = jest.fn(async () => ({
            ok: true,
            json: async () => ({ account: 'alice', eligible: ['関与'], autoMineToAnki: true }),
        }));
        (mineHeardTarget as jest.Mock).mockResolvedValue({ ok: true, ankiPending: true });
        const key = Object.keys(data).find((k) => k.startsWith('saviTargetMine:'))!;
        for (let i = 0; i < 20 && !data[key].exhausted; i++) {
            await drainTargetMines('', async () => config);
            if (!data[key].exhausted) now = data[key].retryAt;
        }
        expect(data[key].exhausted).toBe(true);
        expect(now - start).toBeGreaterThan(12 * 60 * 60_000);
        expect(now - start).toBeLessThan(24 * 60 * 60_000);
        expect((global as any).fetch).toHaveBeenCalledTimes(12);
    } finally {
        clock.mockRestore();
    }
});

it.each([400, 409])('preserves a durable mine when cloud eligibility returns HTTP %s', async (status) => {
    await queueTargetMines('', 'alice', [mine('関与')]);
    (global as any).fetch = jest.fn(async () => ({ ok: false, status }));
    await drainTargetMines('', async () => config);
    const row = Object.values(data).find((row) => row.payload);
    expect(row).toBeDefined();
    expect(row.attempts).toBe(1);
    expect(row.retryAt).toBeGreaterThan(Date.now());
    expect(mineHeardTarget).not.toHaveBeenCalled();
});

it('leaves a mine queued without consuming retries while owner identity is unavailable', async () => {
    await queueTargetMines('', 'alice', [mine('関与')]);
    global.fetch = jest.fn();
    await drainTargetMines('', async () => ({ ...config, accountJwt: undefined }));
    expect(global.fetch).not.toHaveBeenCalled();
    expect(mineHeardTarget).not.toHaveBeenCalled();
    const row = Object.values(data).find((item) => item.payload);
    expect(row.payload.account).toBe('alice');
    expect(row.attempts ?? 0).toBe(0);
});

it.each(['alice', 'bob'])('holds a mine when eligibility races with a new session for %s', async (userId) => {
    await queueTargetMines('', 'alice', [mine('関与')]);
    (global as any).fetch = jest.fn(async () => ({
        ok: true,
        json: async () => {
            (storedAccount as jest.Mock).mockResolvedValue({ userId, accessToken: 'rotated' });
            return { account: 'alice', eligible: ['関与'], autoMineToAnki: false };
        },
    }));
    await drainTargetMines('', async () => config);
    expect(mineHeardTarget).not.toHaveBeenCalled();
    const row = Object.values(data).find((item) => item.payload?.account === 'alice');
    expect(row).toBeDefined();
    expect(row.attempts ?? 0).toBe(0);
    expect(row.retryAt).toBeUndefined();
});

it('preserves the owner-bound item on a daemon 403 and sends it once after a successful retry', async () => {
    await queueTargetMines('', 'alice', [mine('関与')]);
    (global as any).fetch = jest.fn(async () => ({
        ok: true,
        json: async () => ({ account: 'alice', eligible: ['関与'], autoMineToAnki: false }),
    }));
    (mineHeardTarget as jest.Mock)
        .mockRejectedValueOnce(Object.assign(new Error('owner required'), { status: 403 }))
        .mockResolvedValueOnce({ ok: true });
    const key = Object.keys(data).find((k) => k.startsWith('saviTargetMine:'))!;
    await drainTargetMines('', async () => config);
    expect(data[key].done).toBeFalsy();
    expect(data[key].payload.account).toBe('alice');
    expect(data[key].retryAt).toBeGreaterThan(Date.now());
    expect(JSON.stringify(data[key])).not.toContain(config.accountJwt);
    await drainTargetMines('', async () => config);
    expect(mineHeardTarget).toHaveBeenCalledTimes(1);
    data[key].retryAt = Date.now() - 1;
    await drainTargetMines('', async () => config);
    expect(mineHeardTarget).toHaveBeenCalledTimes(2);
    expect(data[key].done).toBe(true);
    expect(data[key].payload).toBeUndefined();
});
