import { subscribeCommands } from './messages';

jest.mock('../i18n', () => ({ i18nInit: jest.fn() }));
jest.mock('../pages', () => ({ currentPageDelegate: jest.fn() }));
jest.mock('../build-flags', () => ({ isFirefoxBuild: false }));
jest.mock('@/lib/subtitle-reader', () => ({ SubtitleReader: jest.fn() }));
jest.mock('@/savi/account', () => ({ storedAccount: async () => ({ userId: 'synthetic-owner' }) }));

beforeAll(() => {
    Object.defineProperty(global, 'crypto', { configurable: true, value: require('crypto').webcrypto });
    Object.assign(globalThis, {
        TextEncoder: require('util').TextEncoder,
        browser: {
            runtime: { id: 'savi-test', onMessage: { addListener: jest.fn() } },
        },
    });
});

const fixture = () => {
    const src = 'file:///synthetic/video.mp4';
    const video = Object.assign(new EventTarget(), {
        isConnected: true,
        seeking: false,
        currentSrc: src,
        currentTime: 5.421,
        duration: 121,
        readyState: 4,
        paused: true,
        play: jest.fn(),
        pause: jest.fn(),
        seekable: { length: 1, start: () => 0, end: () => 121 },
    });
    const binding: any = {
        uniqueVideoSource: () => true,
        video,
        _registeredVideoSrc: src,
        _syncedTimestamp: 123,
        _lastSyncedLocation: location.href,
        synced: true,
        subscribed: true,
        recordingMedia: false,
        subtitleController: {
            subtitleFileNames: ['first.vtt', 'translation.vtt'],
            translationTracks: new Set([1]),
            subtitles: [
                { text: 'private caption', start: 1, end: 4, track: 0 },
                { text: 'translation', start: 2, end: 5, track: 1 },
            ],
        },
        dictionary: { onRequestStatisticsSeek: jest.fn(), onRequestStatisticsMineSentences: jest.fn() },
        seek: jest.fn((seconds: number) => {
            video.currentTime = seconds;
            queueMicrotask(() => video.dispatchEvent(new Event('seeked')));
        }),
    };
    subscribeCommands(binding);
    const send = (position?: unknown, src = binding._registeredVideoSrc) =>
        new Promise<any>((resolve) => {
            const handled = binding.listener(
                {
                    sender: 'savi-extension-to-video',
                    src,
                    message: { command: 'savi-update-position', position, deadline: Date.now() + 8000 },
                },
                { id: 'savi-test' },
                resolve
            );
            if (!handled) resolve(undefined);
        });
    return { binding, video, send };
};

test('an exact reselected video and ordered tracks can resume paused at the saved point', async () => {
    const initial = fixture();
    const saved = await initial.send();
    expect(saved?.position?.seconds).toBe(5.421);
    expect(JSON.stringify(saved)).not.toMatch(/synthetic|video.mp4|caption|vtt|owner|file:|translation/);
    expect(initial.binding.seek).not.toHaveBeenCalled();
    const fresh = fixture();
    fresh.video.currentTime = 0;
    expect(await fresh.send(saved.position)).toEqual({ ok: true });
    expect(fresh.binding.seek).toHaveBeenCalledWith(5.421);
    expect(fresh.video.play).not.toHaveBeenCalled();
    expect(fresh.video.pause).not.toHaveBeenCalled();
    expect(fresh.video.paused).toBe(true);
    expect(await fresh.send(saved.position, 'other')).toBeUndefined();
});

test.each([
    'media',
    'duration',
    'track order',
    'cue',
    'unseekable',
    'recording',
    'stale route',
    'live',
    'expired',
    'not ready',
])('refuses unsafe playback restoration (%s)', async (kind) => {
    const { send, binding, video } = fixture();
    const { position } = await send();
    video.currentTime = 1;
    if (kind === 'media') binding._registeredVideoSrc = video.currentSrc = 'file:///synthetic/other.mp4';
    if (kind === 'duration') video.duration = 250;
    if (kind === 'track order') binding.subtitleController.subtitleFileNames.reverse();
    if (kind === 'cue') binding.subtitleController.subtitles[1].text = 'changed';
    if (kind === 'unseekable') video.seekable.length = 0;
    if (kind === 'recording') binding.recordingMedia = true;
    if (kind === 'stale route') binding._lastSyncedLocation = 'https://other.invalid/';
    if (kind === 'live') video.duration = Infinity;
    if (kind === 'expired') position.savedAt = Date.now() - 86400000;
    if (kind === 'not ready') video.readyState = 0;
    expect(await send(position)).toEqual({ ok: false });
    expect(binding.seek).not.toHaveBeenCalled();
});

test('a replacement selection or manual seek during identity matching wins', async () => {
    const { send, binding, video } = fixture();
    const { position } = await send();
    video.currentTime = 0;
    const pending = send(position);
    binding._syncedTimestamp++;
    expect(await pending).toEqual({ ok: false });
    const next = send(position);
    video.currentTime = 88;
    expect(await next).toEqual({ ok: false });
    expect(binding.seek).not.toHaveBeenCalled();
});

test('declines a second live element with the same registered source', async () => {
    const { binding, send, video } = fixture();
    const { position } = await send();
    binding.uniqueVideoSource = () => false;
    video.currentTime = 0;
    expect(await send(position)).toEqual({ ok: false });
    expect(binding.seek).not.toHaveBeenCalled();
});

test.each(['seeked', 'error', 'emptied', 'replacement'])(
    'waits for the decoder before reporting success (%s)',
    async (event) => {
        const { binding, send, video } = fixture();
        const { position } = await send();
        video.currentTime = 0;
        binding.seek.mockImplementation((seconds: number) => {
            video.currentTime = seconds;
            video.seeking = true;
            setTimeout(() => {
                video.seeking = false;
                if (event === 'replacement') binding._syncedTimestamp++;
                video.dispatchEvent(new Event(event === 'replacement' ? 'seeked' : event));
            }, 5);
        });
        expect(await send(position)).toEqual({ ok: event === 'seeked' });
    }
);
