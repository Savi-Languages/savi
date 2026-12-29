import { uiFrameForPage } from './ui-frame';
import { fetchLocalization } from './localization-fetcher';

let mockIsFirefox = false;

jest.mock('./build-flags', () => ({
    get isFirefoxBuild() {
        return mockIsFirefox;
    },
}));
jest.mock('./frame-bridge-client', () => ({
    __esModule: true,
    default: jest.fn(() => ({ bind: jest.fn(), unbind: jest.fn() })),
}));
jest.mock('./localization-fetcher', () => ({ fetchLocalization: jest.fn() }));

test.each([false, true])('loads the shared frame shell in Firefox: %s', async (firefox) => {
    mockIsFirefox = firefox;
    const localization = { lang: 'es', strings: { close: 'Cerrar' } };
    jest.mocked(fetchLocalization).mockResolvedValue(localization);
    const originalBrowser = Object.getOwnPropertyDescriptor(globalThis, 'browser');
    Object.defineProperty(globalThis, 'browser', {
        configurable: true,
        value: { runtime: { getURL: (path: string) => 'https://extension.test' + path } },
    });

    const anki = uiFrameForPage('anki');
    const notification = uiFrameForPage('notification');
    try {
        anki.language = 'es';
        await anki.bind();
        const documentInFrame = (frame: HTMLIFrameElement) =>
            firefox ? new DOMParser().parseFromString(frame.srcdoc, 'text/html') : frame.contentDocument!;
        const ankiPage = documentInFrame(anki.frame!);

        expect(fetchLocalization).toHaveBeenCalledWith('es');
        expect(ankiPage.title).toBe('asbplayer - Anki');
        expect(ankiPage.getElementById('root')?.getAttribute('style')).toBe('width:100%;height:100vh;');
        expect(JSON.parse(ankiPage.getElementById('loc')!.textContent!)).toEqual(localization);
        expect(ankiPage.querySelector('[type="module"]')?.getAttribute('src')).toBe(
            'https://extension.test/anki-ui.js'
        );
        expect(ankiPage.querySelector('style')?.textContent).toContain('/fonts/fonts.css');

        await notification.bind();
        const notificationPage = documentInFrame(notification.frame!);
        expect(notificationPage.title).toBe('asbplayer');
        expect(notificationPage.querySelector('[type="module"]')?.getAttribute('src')).toBe(
            'https://extension.test/notification-ui.js'
        );
    } finally {
        anki.unbind();
        notification.unbind();
        if (originalBrowser) {
            Object.defineProperty(globalThis, 'browser', originalBrowser);
        } else {
            Reflect.deleteProperty(globalThis, 'browser');
        }
    }
});
