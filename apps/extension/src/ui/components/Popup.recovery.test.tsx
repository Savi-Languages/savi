import { act, type ComponentProps } from 'react';
import { createRoot } from 'react-dom/client';
import Popup from './Popup';
import { noteProblem } from '@/savi/player-problems';
import { problemCodes, report } from '@/player/services/player-recovery';

jest.mock('../hooks/use-i18n', () => ({ useI18n: () => ({ initialized: true }) }));
jest.mock('../hooks/use-savi-account', () => ({ useSaviAccount: () => ({}) }));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
jest.mock('@/savi/account', () => ({ storedAccount: async () => undefined }));
jest.mock('@/savi/watch-review/PersonalStats', () => () => null);
jest.mock('@/savi/capture/ClipNoteDetails', () => () => null);

test('reopen failed subtitles and recover safely from the popup without replaying any writes', async () => {
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
    const store: Record<string, number> = { 'soak.clip.synthetic': 1, pending: 2 };
    const get = jest.fn(async () => ({ ...store }));
    const runtime = {
        getManifest: () => ({ version: '1.2.3' }),
        getURL: (path: string) => 'chrome-extension://synthetic' + path,
        sendMessage: jest.fn().mockResolvedValue({ active: true, title: 'private title' }),
    };
    const tabs = {
        query: jest.fn().mockResolvedValue([{ id: 42, url: 'https://private.invalid/' }]),
        create: jest.fn().mockResolvedValue({}),
        sendMessage: jest.fn().mockResolvedValue(undefined),
    };
    const local = {
        get,
        set: async (patch: Record<string, number>) => Object.assign(store, patch),
        remove: async (keys: string[]) => keys.forEach((k) => delete store[k]),
    };
    const onChanged = { addListener: jest.fn(), removeListener: jest.fn() };
    Object.assign(globalThis, { browser: { storage: { local, onChanged }, tabs, runtime } });
    const container = document.body.appendChild(document.createElement('div'));
    const root = createRoot(container);
    const click = async (text: string) => {
        const button = Array.from(document.querySelectorAll('button')).find((b) => b.textContent === text);
        if (!button) throw Error('Missing button ' + text);
        await act(async () => button.click());
    };
    const help = 'Player help and recent alerts';
    try {
        const props = { settings: { saviDaemonUrl: '' } } as ComponentProps<typeof Popup>;
        await act(async () => root.render(<Popup {...props} />));
        problemCodes.forEach(noteProblem);
        get.mockRejectedValueOnce(Error('private title'));
        await click(help);
        expect(container.textContent).toContain('Could not load recent alerts');
        expect(document.querySelector('pre')).toBeNull();
        await click(help);
        expect(document.querySelector('pre')?.textContent).toEqual(report('1.2.3', problemCodes));
        await click('Close');
        await click(help);
        tabs.query.mockResolvedValueOnce([]);
        await click('Open track picker');
        expect(tabs.sendMessage).not.toHaveBeenCalled();
        expect(document.body.textContent).toContain('Could not reach the video');
        tabs.sendMessage.mockRejectedValueOnce(Error('private title'));
        await click('Open track picker');
        expect(document.body.textContent).not.toContain('private title');
        await click('Open track picker');
        expect(tabs.query).toHaveBeenLastCalledWith({ active: true, currentWindow: true });
        expect(tabs.sendMessage).toHaveBeenLastCalledWith(42, {
            sender: 'asbplayer-extension-to-video',
            message: { command: 'toggle-video-select' },
        });
        await click('Check recording status');
        expect(document.body.textContent).toContain('Recording is active.');
        expect(runtime.sendMessage.mock.calls.every(([m]) => m.message.command === 'savi-capture-state')).toBe(true);
        await click('Open dictionaries');
        await click('Open connection settings');
        expect(tabs.create.mock.calls).toEqual(
            ['annotation', 'savi-settings'].map((section) => [
                {
                    active: true,
                    url: 'chrome-extension://synthetic/options.html#' + section,
                },
            ])
        );
        await click('Dismiss subtitles');
        expect(document.querySelector('pre')?.textContent).not.toContain('subtitles');
        await click('Open clip notes');
        expect(document.body.textContent).toContain('Sign in to see your notes.');
        await click('Close');
        await click(help);
        await click('Dismiss all alerts');
        expect(document.body.textContent).toContain('No recent alerts.');
        expect(store).toEqual({ 'soak.clip.synthetic': 1, pending: 2 });
    } finally {
        await act(async () => root.unmount());
        container.remove();
    }
});
