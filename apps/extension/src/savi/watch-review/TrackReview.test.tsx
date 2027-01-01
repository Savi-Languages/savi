import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { DictionaryStatisticsRawTrackSnapshot } from '@/lib/dictionary-statistics';
import { storedAccount, currentAccessToken } from '../account';
import TrackReview from './TrackReview';
import { STUDY_CHANGED_KEY } from './study-changes';

jest.mock('../cloud-client', () => ({ resolveCloudBase: (url: string) => url }));
jest.mock('../account', () => ({ storedAccount: jest.fn(), currentAccessToken: jest.fn() }));

it('updates an open track on study changes and drops late, denied, offline and signed-out reports', async () => {
    const globals = globalThis as any;
    const previous = { browser: globals.browser, fetch: globals.fetch, act: globals.IS_REACT_ACT_ENVIRONMENT };
    globals.IS_REACT_ACT_ENVIRONMENT = true;
    const listeners = new Set<(changes: Record<string, unknown>) => void>();
    globals.browser = {
        storage: {
            onChanged: {
                addListener: (fn: () => void) => listeners.add(fn),
                removeListener: (fn: () => void) => listeners.delete(fn),
            },
        },
    };
    const change = (key: string) =>
        act(async () => {
            for (const fn of listeners) fn({ [key]: {} });
        });
    const account = storedAccount as jest.Mock;
    account.mockResolvedValue({ userId: 'a', accessToken: 'synthetic' });
    (currentAccessToken as jest.Mock).mockResolvedValue('synthetic');
    const ok = (body: unknown) => ({ ok: true, json: async () => body });
    const answer = (bucket: string) => ok({ review: { lang: 'ja', dueAtMs: {} }, buckets: { 川: bucket } });
    let respond = async (): Promise<unknown> => answer('word_box');
    const requests = jest.fn(async (url: string) => (url.endsWith('/v2/settings') ? ok({ settings: {} }) : respond()));
    globals.fetch = requests;
    const snapshot = {
        track: 1,
        progress: { current: 1, total: 1 },
        stats: {
            sentences: {
                0: { track: 1, text: '川', tokenization: { tokens: [{ pos: [0, 1], states: [] }] } },
            },
        },
    } as unknown as DictionaryStatisticsRawTrackSnapshot;
    const host = document.createElement('div');
    const root = createRoot(host);
    try {
        await act(async () => root.render(<TrackReview snapshot={snapshot} cloudUrl="http://localhost" />));
        expect(host.textContent).toContain('Track 2 · JA');
        expect(host.textContent).toContain('Learning · 1');
        respond = async () => answer('known');
        await change(STUDY_CHANGED_KEY);
        expect(host.textContent).toContain('Known · 1');
        expect(host.textContent).toContain('Learning · 0');

        let release!: (value: unknown) => void;
        respond = () =>
            new Promise((resolve) => {
                release = resolve;
            });
        await change(STUDY_CHANGED_KEY);
        expect(host.textContent).not.toContain('川');
        account.mockResolvedValue({ userId: 'b', accessToken: 'synthetic-b' });
        (currentAccessToken as jest.Mock).mockResolvedValue('synthetic-b');
        respond = async () => ({ ok: false, status: 403 });
        await change('saviAccount');
        await act(async () => release(answer('known')));
        expect(host.textContent).toContain('Permission required');
        expect(host.textContent).not.toContain('川');

        respond = async () => answer('new');
        await act(async () => host.querySelector('button')!.click());
        expect(host.textContent).toContain('New · Unscheduled');
        Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
        const count = requests.mock.calls.length;
        await act(async () => {
            window.dispatchEvent(new Event('offline'));
        });
        expect(host.textContent).toContain('Offline');
        expect(host.textContent).not.toContain('川');
        Reflect.deleteProperty(navigator, 'onLine');
        account.mockResolvedValue(undefined);
        await act(async () => {
            window.dispatchEvent(new Event('online'));
        });
        expect(host.textContent).toContain('Sign in');
        expect(requests).toHaveBeenCalledTimes(count);
    } finally {
        Reflect.deleteProperty(navigator, 'onLine');
        await act(async () => root.unmount());
        globals.browser = previous.browser;
        globals.fetch = previous.fetch;
        globals.IS_REACT_ACT_ENVIRONMENT = previous.act;
    }
    expect(listeners.size).toBe(0);
});
