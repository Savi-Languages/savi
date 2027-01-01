import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { putRoamingSetting } from '../cloud-settings';
import PersonalStats from './PersonalStats';

jest.mock('../cloud-client', () => ({ resolveCloudBase: (url: string) => url }));
jest.mock('../account', () => ({
    storedAccount: async () => ({ userId: 'reader', accessToken: 'synthetic' }),
    currentAccessToken: async () => 'synthetic',
}));

it('refreshes the open panel when a delayed language save reaches the server', async () => {
    const globals = globalThis as any;
    const original = { browser: globals.browser, fetch: globals.fetch, act: globals.IS_REACT_ACT_ENVIRONMENT };
    globals.IS_REACT_ACT_ENVIRONMENT = true;
    type Listener = (changes: Record<string, unknown>) => void;
    const listeners = new Set<Listener>();
    const cache: Record<string, unknown> = {};
    globals.browser = {
        storage: {
            local: {
                get: async () => cache,
                set: async (items: Record<string, unknown>) => {
                    Object.assign(cache, items);
                    for (const listen of listeners) listen(items);
                },
            },
            onChanged: {
                addListener: (fn: Listener) => listeners.add(fn),
                removeListener: (fn: Listener) => listeners.delete(fn),
            },
        },
    };
    const base = 'http://localhost';
    const languages: string[] = [];
    const line = {
        id: 'known',
        episodeId: 'youtube:qa',
        episodeTitle: 'My river',
        lang: 'JA-jp',
        lineStartMs: 12340,
        lineEndMs: 13200,
        lineText: 'River bank',
        createdAtMs: 42,
        dismissed: true,
        bookmarked: true,
    };
    let saved = true;
    const sendMessage = jest.fn();
    globals.browser.runtime = { sendMessage };
    const ok = (body: unknown) => ({ ok: true, json: async () => body });
    let accept!: () => void;
    let language = 'ja';
    globals.fetch = async (url: string, init: RequestInit) => {
        if (url === base + '/v2/settings/targetLanguage' && init.method === 'PUT') {
            await new Promise<void>((resolve) => {
                accept = resolve;
            });
            language = JSON.parse(String(init.body)).value;
            return ok({});
        }
        if (url === base + '/v2/settings') return ok({ settings: { targetLanguage: { value: language } } });
        if (url === base + '/v2/watch-review?saved=true')
            return ok({
                items: [
                    { ...line, bookmarked: saved },
                    { ...line, id: 'removed', lineText: 'Removed', state: 'scheduled', bookmarked: false },
                    { ...line, id: 'other', lineText: 'Other language', lang: 'es' },
                    {
                        ...line,
                        id: 'legacy',
                        lineText: 'Legacy item',
                        state: 'scheduled',
                        dismissed: false,
                        bookmarked: undefined,
                        textTiming: 'untimed',
                    },
                ],
            });
        const query = new URL(url).searchParams;
        const lang = query.get('lang')!;
        languages.push(lang);
        return ok({
            lang,
            fromMs: Number(query.get('fromMs')),
            toMs: Number(query.get('toMs')),
            measuredMs: 60000,
            known: null,
            saved: lang === 'ja' ? 3 : 8,
            due: 1,
        });
    };
    const host = document.createElement('div');
    const root = createRoot(host);
    try {
        await act(async () => root.render(<PersonalStats cloudUrl={base} />));
        const toggle = host.querySelector('button')!;
        await act(async () => toggle.click());
        expect(host.textContent).toContain('Saved · 3');
        const find = (text: string) => Array.from(host.querySelectorAll('button')).find((b) => b.textContent === text);
        expect(find('Saved · 3')).toBeDefined();
        await act(async () => find('Saved · 3')!.click());
        expect(host.textContent).toContain('River bank');
        expect(host.textContent).toContain('Legacy item');
        expect(host.textContent).not.toMatch(/Removed|Other language/);
        expect(host.querySelectorAll('button[aria-label^="Go to"]')).toHaveLength(1);
        saved = false;
        await act(async () => find('Go to 00:12')!.click());
        expect(sendMessage).not.toHaveBeenCalled();
        expect(host.textContent).not.toContain('River bank');
        let pending!: Promise<unknown>;
        await act(async () => {
            pending = putRoamingSetting(base, 'targetLanguage', 'es-419');
        });
        expect(languages).not.toContain('es');
        await act(async () => {
            accept();
            await pending;
        });
        expect(host.textContent).toContain('ES · Measured today');
        expect(host.textContent).toContain('Saved · 8');
        expect(host.textContent).not.toContain('Saved · 3');
        await act(async () => toggle.click());
        expect(listeners.size).toBe(0);
    } finally {
        await act(async () => root.unmount());
        globals.browser = original.browser;
        globals.fetch = original.fetch;
        globals.IS_REACT_ACT_ENVIRONMENT = original.act;
    }
});
