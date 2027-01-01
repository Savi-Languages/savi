jest.mock('../account', () => ({ storedAccount: jest.fn() }));
jest.mock('../cloud-client', () => ({ resolveCloudBase: (url: string) => url }));
jest.mock('./target-service', () => ({ targetCloud: jest.fn() }));
import { storedAccount } from '../account';
import { STUDY_CHANGED_KEY } from './study-changes';
import { targetCloud } from './target-service';
import {
    queueWatchInterest,
    drainWatchInterest,
    setImmersionMode,
    watchInterestConfig,
} from './watch-interest-service';
const pending: Record<string, any> = {};
const request = jest.fn();
beforeEach(() => {
    Object.keys(pending).forEach((k) => delete pending[k]);
    jest.clearAllMocks();
    (globalThis as any).browser = {
        storage: {
            local: {
                get: jest.fn(async (key: string | null) => (key ? { [key]: pending[key] } : { ...pending })),
                set: jest.fn(async (values: any) => Object.assign(pending, values)),
                remove: jest.fn(async (key: string) => {
                    delete pending[key];
                }),
            },
        },
    };
    (storedAccount as jest.Mock).mockResolvedValue({ userId: 'a' });
    (targetCloud as jest.Mock).mockResolvedValue({ user: 'a', check: async () => {}, request });
    request.mockImplementation(async (path: string) => {
        if (path === '/v2/settings')
            return { settings: { saviSavePausedHovers: { value: true }, saviImmersionMode: { value: 'explore' } } };
        throw new Error('offline');
    });
});
test('queue survives offline and drains only to its account and backend', async () => {
    const item = {
        lang: 'ja',
        episodeId: 'netflix:1',
        kind: 'hover',
        dwellMs: 1500,
        lineText: '準備に手間取った',
        lineStartMs: 1000,
        lineEndMs: 2000,
    };
    expect(await queueWatchInterest('local', 'b', item)).toEqual({ ok: false });
    expect(await queueWatchInterest('local', 'a', item)).toEqual({ ok: true });
    await drainWatchInterest('local').catch(() => {});
    const keys = () => Object.keys(pending).filter((k) => k.startsWith('saviWatchInterest:'));
    expect(keys()).toHaveLength(1);
    await drainWatchInterest('production');
    expect(keys()).toHaveLength(1);
    request.mockImplementation(async (path: string) =>
        path === '/v2/settings'
            ? { settings: { saviSavePausedHovers: { value: true }, saviImmersionMode: { value: 'explore' } } }
            : {}
    );
    expect(pending[keys()[0]].retryAt).toBeGreaterThan(Date.now());
    pending[keys()[0]].retryAt = Date.now() - 1;
    await drainWatchInterest('local');
    expect(keys()).toHaveLength(0);
});

test("never caches a switched account's consent under the previous account", async () => {
    (storedAccount as jest.Mock).mockResolvedValueOnce({ userId: 'a' }).mockResolvedValueOnce({ userId: 'b' });
    (targetCloud as jest.Mock).mockResolvedValue({
        user: 'b',
        check: async () => {},
        request: async () => ({
            settings: { saviSavePausedHovers: { value: true }, saviImmersionMode: { value: 'explore' } },
        }),
    });

    await expect(watchInterestConfig('local')).resolves.toEqual({ account: 'b', mode: 'watch', enabled: false });
    expect(browser.storage.local.set).not.toHaveBeenCalled();
});

test('Watch blocks automatic hover mining but permits deliberate bookmarks', async () => {
    request.mockImplementation(async (path: string) =>
        path === '/v2/settings'
            ? { settings: { saviSavePausedHovers: { value: true }, saviImmersionMode: { value: 'watch' } } }
            : {}
    );
    const item = {
        lang: 'ja',
        episodeId: 'netflix:2',
        kind: 'hover',
        dwellMs: 1500,
        lineText: 'そうなんだ',
        lineStartMs: 1000,
        lineEndMs: 2000,
    };
    expect(await queueWatchInterest('local', 'a', item)).toEqual({ ok: false });
    expect(await queueWatchInterest('local', 'a', { ...item, kind: 'bookmark' })).toEqual({ ok: true });
});
const untimedItem = {
    lang: 'ja',
    episodeId: 'spotify:track:1234567890123456789012',
    kind: 'bookmark',
    lineText: '最初の行',
    textTiming: 'untimed',
    lineStartMs: 0,
    lineEndMs: 0,
};

const timedItem = {
    ...untimedItem,
    episodeId: 'netflix:37',
    textTiming: 'timed',
    lineStartMs: 500,
    lineEndMs: 1800,
};
const entries = () => Object.keys(pending).filter((key) => key.startsWith('saviWatchInterest:'));
function enqueue(item: typeof timedItem) {
    pending['saviWatchInterest:fixture'] = { base: 'local', account: 'a', item };
}
test.each([timedItem, untimedItem])('restores a removed $textTiming moment without rescheduling it', async (item) => {
    enqueue(item);
    request.mockImplementation(async (path: string, method: string) => {
        if (path === '/v2/settings') return { settings: {} };
        return { ...item, id: 'saved/id', bookmarked: method === 'PUT' };
    });
    await drainWatchInterest('local');
    expect(request).toHaveBeenCalledWith('/v2/watch-review/saved%2Fid', 'PUT', {
        rating: 'save_bookmark',
        actionId: expect.any(String),
    });
    expect(entries()).toHaveLength(0);
});
test('accepts a fresh explicit save while an earlier restoration is waiting for retry', async () => {
    const ids: string[] = [];
    request.mockImplementation(async (path: string, method: string, body: { actionId: string }) => {
        if (path === '/v2/settings') return { settings: {} };
        if (method === 'PUT') {
            ids.push(body.actionId);
            if (ids.length === 1) throw Error('lost reply');
        }
        return { ...timedItem, id: 'row', bookmarked: method === 'PUT' };
    });
    await queueWatchInterest('local', 'a', timedItem);
    await drainWatchInterest('local');
    expect(pending[entries()[0]].retryAt).toBeGreaterThan(Date.now());
    await drainWatchInterest('local');
    expect(ids).toHaveLength(1);
    await queueWatchInterest('local', 'a', timedItem);
    await drainWatchInterest('local');
    expect(ids).toHaveLength(2);
    expect(ids[1]).not.toBe(ids[0]);
    expect(entries()).toHaveLength(0);
});
test('does not rewrite an existing bookmark or a paused hover', async () => {
    enqueue(timedItem);
    pending['saviWatchInterest:hover'] = { base: 'local', account: 'a', item: { ...timedItem, kind: 'hover' } };
    request.mockImplementation(async (path: string, _method: string, item: typeof timedItem) => {
        if (path === '/v2/settings') return { settings: { saviSavePausedHovers: { value: true } } };
        return { ...item, id: 'row', bookmarked: item.kind === 'bookmark' };
    });
    await drainWatchInterest('local');
    expect(request.mock.calls.filter(([, method]) => method === 'POST')).toHaveLength(2);
    expect(request.mock.calls.some(([, method]) => method === 'PUT')).toBe(false);
    expect(browser.storage.local.set).toHaveBeenCalledTimes(1);
    expect(browser.storage.local.set).toHaveBeenCalledWith({ [STUDY_CHANGED_KEY]: expect.any(String) });
    expect(entries()).toHaveLength(0);
});
test('keeps the same restoration intent across a lost reply and a delayed retry', async () => {
    enqueue(timedItem);
    const ids: string[] = [];
    request.mockImplementation(async (path: string, method: string, body: { actionId: string }) => {
        if (path === '/v2/settings') return { settings: {} };
        if (method === 'PUT') {
            ids.push(body.actionId);
            if (ids.length === 1) throw Error('offline');
        }
        return { ...timedItem, id: 'row', bookmarked: method === 'PUT' };
    });
    await drainWatchInterest('local');
    expect(entries()).toHaveLength(1);
    const key = entries()[0];
    expect(pending[key].retryAt).toBeGreaterThan(Date.now());
    await drainWatchInterest('local');
    expect(ids).toHaveLength(1);
    expect(pending[STUDY_CHANGED_KEY]).toBeUndefined();
    pending[key].retryAt = 0;
    await drainWatchInterest('local');
    expect(ids).toEqual([expect.any(String), ids[0]]);
    expect(pending[STUDY_CHANGED_KEY]).toEqual(expect.any(String));
    expect(entries()).toHaveLength(0);
    enqueue(timedItem);
    await drainWatchInterest('local');
    expect(ids[2]).toEqual(expect.any(String));
    expect(ids[2]).not.toBe(ids[0]);
});
test('finishes a superseded retry without undoing a later removal or blocking a fresh save', async () => {
    enqueue(timedItem);
    const ids: string[] = [];
    request.mockImplementation(async (path: string, method: string, body: { actionId: string }) => {
        if (path === '/v2/settings') return { settings: {} };
        if (method === 'PUT') {
            ids.push(body.actionId);
            if (ids.length === 1) throw Error('reply lost');
        }
        return { ...timedItem, id: 'row', bookmarked: ids.length === 3 };
    });
    await drainWatchInterest('local');
    pending[entries()[0]].retryAt = 0;
    await drainWatchInterest('local');
    expect(entries()).toHaveLength(0);
    expect(ids).toEqual([expect.any(String), ids[0]]);
    enqueue(timedItem);
    await drainWatchInterest('local');
    expect(ids[2]).toEqual(expect.any(String));
    expect(ids[2]).not.toBe(ids[0]);
    expect(entries()).toHaveLength(0);
});
test.each(['account', 'line', 'focus', 'time', 'confirmation'])(
    'does not lose the intent after a changed %s',
    async (change) => {
        enqueue(timedItem);
        let active = true;
        const check = async () => {
            if (!active) throw Error('Account changed');
        };
        (targetCloud as jest.Mock).mockResolvedValue({ user: 'a', check, request });
        request.mockImplementation(async (path: string, method: string) => {
            if (path === '/v2/settings') return { settings: {} };
            if (change === 'account') active = false;
            if (method === 'PUT') return { ...timedItem, id: 'another', bookmarked: true };
            return {
                ...timedItem,
                id: 'row',
                bookmarked: false,
                ...(change === 'line' && { lineText: '違う' }),
                ...(change === 'time' && { lineStartMs: 3000 }),
                ...(change === 'focus' && { focus: '別' }),
            };
        });
        await drainWatchInterest('local');
        expect(entries()).toHaveLength(1);
        expect(request.mock.calls.filter(([, method]) => method === 'PUT')).toHaveLength(
            change === 'confirmation' ? 1 : 0
        );
    }
);

test('queues and retries untimed interests by text, focus, and kind', async () => {
    const focused = { ...untimedItem, focus: '最初' };
    const secondLine = { ...untimedItem, lineText: '次の行' };
    const hover = { ...untimedItem, kind: 'hover', dwellMs: 1500 };
    expect(await queueWatchInterest('local', 'a', untimedItem)).toEqual({ ok: true });
    await drainWatchInterest('local');
    expect(await queueWatchInterest('local', 'a', { ...untimedItem, lineText: '  最初の行  ' })).toEqual({ ok: true });
    expect(await queueWatchInterest('local', 'a', focused)).toEqual({ ok: true });
    expect(await queueWatchInterest('local', 'a', { ...focused, focus: '  最初  ' })).toEqual({ ok: true });
    expect(await queueWatchInterest('local', 'a', secondLine)).toEqual({ ok: true });
    expect(await queueWatchInterest('local', 'a', hover)).toEqual({ ok: true });
    await drainWatchInterest('local');

    const keys = Object.keys(pending).filter((key) => key.startsWith('saviWatchInterest:'));
    expect(keys).toHaveLength(4);
    for (const key of keys) pending[key].retryAt = Date.now() - 1;
    request.mockClear();
    request.mockImplementation(async (path: string, _method: string, item: typeof untimedItem) =>
        path === '/v2/settings'
            ? { settings: { saviSavePausedHovers: { value: true }, saviImmersionMode: { value: 'explore' } } }
            : { ...item, id: 'saved' }
    );
    await drainWatchInterest('local');
    const posted = request.mock.calls
        .filter(([path, method]) => path === '/v2/watch-review' && method === 'POST')
        .map(([, , item]) => item);
    expect(posted).toHaveLength(4);
    expect(posted).toEqual(expect.arrayContaining([untimedItem, focused, secondLine, hover]));
    expect(keys.every((key) => pending[key] === undefined)).toBe(true);
});

test('rejects untimed spans, screenshots, and empty text', async () => {
    for (const invalid of [
        { lineStartMs: 1 },
        { lineEndMs: 1000 },
        { textTiming: undefined },
        { screenshotDataUrl: 'data:image/jpeg;base64,AAAA' },
        { lineText: '   ' },
    ]) {
        expect(await queueWatchInterest('local', 'a', { ...untimedItem, ...invalid })).toEqual({ ok: false });
    }
    expect(Object.keys(pending).filter((key) => key.startsWith('saviWatchInterest:'))).toHaveLength(0);
});

test('keeps an explicit bookmark when the same line already has a hover job', async () => {
    const item = {
        lang: 'ja',
        episodeId: 'netflix:2',
        kind: 'hover',
        dwellMs: 1500,
        lineText: 'そうなんだ',
        lineStartMs: 1000,
        lineEndMs: 2000,
    };
    expect(await queueWatchInterest('local', 'a', item)).toEqual({ ok: true });
    expect(await queueWatchInterest('local', 'a', { ...item, kind: 'bookmark' })).toEqual({ ok: true });
    expect(Object.keys(pending).filter((key) => key.startsWith('saviWatchInterest:'))).toHaveLength(2);
});

test.each([400, 413, 422])(
    'drops a queued row after validation HTTP %s instead of retrying forever',
    async (status) => {
        const item = {
            lang: 'ja',
            episodeId: 'spotify:track:1234567890123456789012',
            kind: 'bookmark',
            lineText: '時間のある行',
            textTiming: 'timed',
            lineStartMs: 1000,
            lineEndMs: 2000,
        };
        expect(await queueWatchInterest('local', 'a', item)).toEqual({ ok: true });
        await drainWatchInterest('local').catch(() => {});
        request.mockImplementation(async (path: string) => {
            if (path === '/v2/settings')
                return { settings: { saviSavePausedHovers: { value: true }, saviImmersionMode: { value: 'explore' } } };
            throw { status };
        });
        const key = Object.keys(pending).find((candidate) => candidate.startsWith('saviWatchInterest:'))!;
        pending[key].retryAt = Date.now() - 1;
        await drainWatchInterest('local');
        expect(pending[key]).toBeUndefined();
    }
);

test.each([401, 403, 408, 429, 500])('retains a queued row after retryable HTTP %s', async (status) => {
    const item = {
        lang: 'ja',
        episodeId: 'spotify:track:1234567890123456789012',
        kind: 'bookmark',
        lineText: '時間のある行',
        textTiming: 'timed',
        lineStartMs: 1000,
        lineEndMs: 2000,
    };
    expect(await queueWatchInterest('local', 'a', item)).toEqual({ ok: true });
    await drainWatchInterest('local').catch(() => {});
    request.mockImplementation(async (path: string) => {
        if (path === '/v2/settings')
            return { settings: { saviSavePausedHovers: { value: true }, saviImmersionMode: { value: 'explore' } } };
        throw { status };
    });
    const key = Object.keys(pending).find((candidate) => candidate.startsWith('saviWatchInterest:'))!;
    pending[key].retryAt = Date.now() - 1;
    await drainWatchInterest('local');
    expect(pending[key].retryAt).toBeGreaterThan(Date.now());
});

describe('local immersion modes', () => {
    test('switches and restores modes without an account or cloud requests', async () => {
        (storedAccount as jest.Mock).mockResolvedValue(null);
        expect(await setImmersionMode('local', 'listen')).toMatchObject({ ok: true, mode: 'listen' });
        expect(await watchInterestConfig('local')).toMatchObject({ enabled: false, mode: 'listen' });
        expect(targetCloud).not.toHaveBeenCalled();
    });
    test('an offline account can switch modes without enabling hover collection', async () => {
        (targetCloud as jest.Mock).mockRejectedValue(new Error('offline'));
        expect(await setImmersionMode('local', 'explore')).toMatchObject({ ok: true });
        expect(await watchInterestConfig('local')).toMatchObject({ mode: 'explore', enabled: false });
    });
    test('local choices survive older cloud settings and stay scoped to account and backend', async () => {
        await setImmersionMode('local', 'listen');
        expect(await watchInterestConfig('local')).toMatchObject({ mode: 'listen' });
        expect(await watchInterestConfig('other')).toMatchObject({ mode: 'explore' });
        (storedAccount as jest.Mock).mockResolvedValue(null);
        expect(await watchInterestConfig('local')).toMatchObject({ mode: 'watch' });
    });
    test('writes locally first and then syncs the timestamped choice to cloud', async () => {
        jest.spyOn(Date, 'now').mockReturnValue(1234);
        await expect(setImmersionMode('local', 'listen')).resolves.toMatchObject({ ok: true, mode: 'listen' });
        expect(Object.values(pending)).toContainEqual({ mode: 'listen', at: 1234 });
        await Promise.resolve();
        await Promise.resolve();
        expect(request).toHaveBeenCalledWith('/v2/settings/saviImmersionMode', 'PUT', {
            value: 'listen',
            updatedAtMs: 1234,
        });
        jest.restoreAllMocks();
    });
    test('a newer cloud timestamp replaces stale local shadow state', async () => {
        pending['saviLocalImmersionMode:["local","a"]'] = { mode: 'listen', at: 100 };
        request.mockImplementation(async (path: string) => {
            if (path === '/v2/settings')
                return {
                    settings: {
                        saviSavePausedHovers: { value: true },
                        saviImmersionMode: { value: 'explore', updatedAtMs: 200 },
                    },
                };
            return {};
        });
        expect(await watchInterestConfig('local')).toMatchObject({ mode: 'listen' });
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
        expect(await watchInterestConfig('local')).toMatchObject({ mode: 'explore' });
    });
});

test('honors bookmark retry backoff even when automatic hover saving is disabled', async () => {
    const item = {
        lang: 'ja',
        episodeId: 'netflix:5',
        kind: 'bookmark',
        lineText: 'retry later',
        lineStartMs: 1000,
        lineEndMs: 2000,
    };
    expect(await queueWatchInterest('local', 'a', item)).toEqual({ ok: true });
    await new Promise((resolve) => setTimeout(resolve, 0));
    const key = Object.keys(pending).find((candidate) => candidate.startsWith('saviWatchInterest:'))!;
    pending[key].retryAt = Date.now() + 60_000;
    request.mockClear();
    request.mockImplementation(async (path: string) => {
        if (path === '/v2/settings') return { settings: { saviSavePausedHovers: { value: false } } };
        throw new Error('must not retry during backoff');
    });

    await drainWatchInterest('local');

    expect(request).toHaveBeenCalledTimes(1);
    expect(pending[key]).toBeDefined();
});

test('an empty or unrelated watch-interest outbox performs no cloud request', async () => {
    pending['saviWatchInterest:other'] = { account: 'b', base: 'local', item: { kind: 'bookmark' } };
    await drainWatchInterest('local');
    expect(targetCloud).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
});

it.each([undefined, null, NaN, '1500', 1499, 1500.5])(
    'rejects an invalid hover duration %s before queueing',
    async (dwellMs) => {
        const item = {
            lang: 'ja',
            episodeId: 'spotify:track:123',
            kind: 'hover',
            dwellMs,
            lineText: '今日',
        };
        for (const clock of [
            { lineStartMs: 0, lineEndMs: 0, textTiming: 'untimed' },
            { lineStartMs: 1000, lineEndMs: 2500 },
        ]) {
            expect(await queueWatchInterest('local', 'a', { ...item, ...clock })).toEqual({ ok: false });
        }
        expect(Object.keys(pending).filter((k) => k.startsWith('saviWatchInterest:'))).toHaveLength(0);
    }
);
