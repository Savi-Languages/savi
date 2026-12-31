import { act, type ComponentProps } from 'react';
import { createRoot } from 'react-dom/client';
import Popup from './Popup';

jest.mock('../hooks/use-i18n', () => ({ useI18n: () => ({ initialized: true }) }));
jest.mock('../hooks/use-savi-account', () => ({ useSaviAccount: () => ({}) }));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
jest.mock('@/savi/watch-review/PersonalStats', () => () => null);
jest.mock('@/savi/capture/SavedClips', () => () => null);
jest.mock('@/savi/capture/SaviCapturePanel', () => () => null);

test('Later keeps the video open and the popup can resume after the extension updates', async () => {
    const store: Record<string, unknown> = { 'soak.update.pending': { from: '1.2.3', to: '1.2.4' } };
    const local = { get: async () => ({ ...store }), set: async (patch: object) => Object.assign(store, patch) };
    const onChanged = { addListener: jest.fn(), removeListener: jest.fn() };
    let version = '1.2.3';
    const runtime = { getManifest: () => ({ version }), reload: jest.fn(), sendMessage: jest.fn() };
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, browser: { storage: { local, onChanged }, runtime } });
    const container = document.body.appendChild(document.createElement('div'));
    const root = createRoot(container);
    const props = { settings: {} } as ComponentProps<typeof Popup>;
    const open = async () => {
        await act(async () => root.render(<Popup key={version} {...props} />));
    };
    const click = async (name: string) => {
        const button = Array.from(container.querySelectorAll('button')).find((b) => b.textContent === name);
        if (!button) throw Error('Missing ' + name);
        await act(async () => button.click());
    };
    try {
        await open();
        await click('Later');
        expect(runtime.reload).not.toHaveBeenCalled();
        expect(runtime.sendMessage).not.toHaveBeenCalled();
        await click('Show deferred update');
        runtime.sendMessage.mockRejectedValueOnce(Error('file:///private.srt'));
        await click('Save position for update');
        expect(container.textContent).toMatch(/could not/i);
        expect(container.textContent).not.toContain('private.srt');
        runtime.sendMessage.mockImplementationOnce(async () => {
            store['soak.update.position'] = {
                guest: {
                    seconds: 5.421,
                    salt: 'f'.repeat(32),
                    fingerprint: 'a'.repeat(64),
                    savedAt: Date.now(),
                },
            };
            return { ok: true };
        });
        await click('Save position for update');
        expect(runtime.sendMessage.mock.calls[1][0].message.action).toBe('save');
        version = '1.2.4';
        await open();
        expect(container.textContent).not.toContain('Save position for update');
        expect(container.textContent).toContain('00:05');
        runtime.sendMessage.mockResolvedValueOnce({ ok: false });
        await click('Restore position');
        expect(container.textContent).toMatch(/reselect/i);
        expect(store['soak.update.position']).toBeDefined();
        runtime.sendMessage.mockImplementationOnce(async () => {
            delete store['soak.update.position'];
            return { ok: true };
        });
        await click('Restore position');
        expect(runtime.sendMessage.mock.calls[3][0].message.action).toBe('restore');
        expect(container.textContent).not.toContain('Restore position');
        expect(runtime.reload).not.toHaveBeenCalled();
    } finally {
        await act(async () => root.unmount());
        container.remove();
    }
});
