import { SpotifyPanel } from './spotify-panel';

const id = '1234567890123456789012';
let sent: any[] = [];
function fixture() {
    document.body.innerHTML = `<footer data-testid="now-playing-bar"><div data-testid="now-playing-widget"><a data-testid="context-item-link" href="/track/${id}">Synthetic song</a></div><span data-testid="playback-position">0:01</span><span data-testid="playback-duration">1:00</span><button data-testid="control-button-playpause" aria-label="Play"></button></footer><audio></audio>`;
    const media = document.querySelector('audio')!;
    Object.defineProperties(media, {
        duration: { value: 60 },
        readyState: { value: 3 },
        paused: { value: true, writable: true },
        currentTime: { value: 1, writable: true },
    });
    return media;
}
const send = async (message: any) => {
    sent.push(message);
    if (message.command === 'savi-watch-interest-config')
        return { account: 'synthetic', mode: 'explore', enabled: true };
    if (message.command === 'savi-tokenize') return { tokens: [] };
    return { ok: true };
};
const settle = async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
};
async function autoFixture(
    options: { autoCapture?: boolean; muted?: boolean; untimed?: boolean; fail?: boolean; native?: boolean } = {}
) {
    const p = new SpotifyPanel({
        send: async (message) => {
            const result = await send(message);
            if (message.command === 'savi-start-capture')
                return { started: !options.fail, audio: { state: 'recording' } };
            if (message.command === 'savi-stop-capture') return { stopped: true };
            return result;
        },
        settings: async () => ({
            lang: 'ja',
            enabled: false,
            muted: options.muted ?? false,
            autoCapture: options.autoCapture ?? true,
        }),
    });
    p.start();
    await settle();
    const root = document.querySelector('[data-savi-spotify]')!.shadowRoot!;
    const importLines = () => {
        root.querySelector('textarea')!.value = options.untimed
            ? 'こんにちは'
            : '00:00:00.000 --> 00:01:00.000\nこんにちは';
        Array.from(root.querySelectorAll('button'))
            .find((b) => b.textContent === 'Use this text')!
            .click();
    };
    if (!options.native) importLines();
    const media = document.querySelector('audio')!;
    const advance = async (steps = 8) => {
        for (let i = 0; i < steps; i++) {
            media.currentTime += 0.25 * media.playbackRate;
            document.querySelector('[data-testid="playback-position"]')!.textContent =
                `0:${Math.floor(media.currentTime).toString().padStart(2, '0')}`;
            jest.advanceTimersByTime(250);
            await settle();
        }
    };
    const play = () => {
        Object.defineProperty(media, 'paused', { value: false, writable: true });
        document.querySelector('[data-testid="control-button-playpause"]')!.setAttribute('aria-label', 'Pause');
    };
    return { p, root, media, advance, play, importLines };
}
beforeEach(() => {
    jest.useFakeTimers();
    sent = [];
    window.history.replaceState({}, '', '/');
    fixture();
    jest.spyOn(document, 'hasFocus').mockReturnValue(true);
});
afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
    document.body.replaceChildren();
});

export { autoFixture, settle, sent, send, id };
