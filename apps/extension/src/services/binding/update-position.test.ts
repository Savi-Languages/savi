import { subscribeCommands } from './messages';
import OpenSavedHandler from '@/handlers/open-saved-handler';
import DictionaryHandler from '@/handlers/dictionary/dictionary-handler';
import { savedPoint } from '@/savi/watch-review/saved-examples';
import { ExtensionDictionaryStorage } from '../extension-dictionary-storage';
import { SaviEngagementReporter } from '@/savi/playback/engagement-reporter';
import type { SaviEngagementSessionMessage } from '@/savi/messages';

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

const fixture = (storage?: ExtensionDictionaryStorage) => {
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
        dictionary: storage ?? { onRequestStatisticsSeek: jest.fn(), onRequestStatisticsMineSentences: jest.fn() },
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

test('stats seeks target one video and refocusing counts each second only once', async () => {
    const listeners = browser.runtime.onMessage.addListener as jest.Mock;
    listeners.mockClear();
    const a = fixture(new ExtensionDictionaryStorage());
    const b = fixture(new ExtensionDictionaryStorage());
    b.binding._registeredVideoSrc = b.video.currentSrc = 'file:///synthetic/other.mp4';
    a.video.paused = false;
    const request = (timestamp: number) => {
        for (const [listener] of listeners.mock.calls) {
            listener({
                sender: 'asbplayer-extension-to-video',
                message: { command: 'dictionary-request-statistics-seek', mediaId: a.video.currentSrc, timestamp },
            });
        }
    };
    let now = 0;
    const send = jest.fn(async (_message: SaviEngagementSessionMessage) => ({ ok: true }));
    const reporter = new SaviEngagementReporter({
        enabled: async () => true,
        targetLanguage: async () => 'ja',
        episodeId: () => 'youtube:qa',
        lastInteractionAt: () => 0,
        send,
        now: () => now,
        wallNow: () => 1_753_189_200_000 + now,
        newId: () => 'id-' + now,
    });
    await reporter.start();
    const watch = (focused: boolean) => {
        for (let i = 0; i <= 10; i++) {
            reporter.tick({ playing: !a.video.paused, visible: true, focused });
            if (i < 10) now += 1000;
        }
    };
    watch(true);
    request(90000);
    watch(false);
    request(2000);
    watch(true);
    reporter.flush();
    reporter.flush();
    expect(send.mock.calls.map(([m]) => m)).toEqual(
        ['watch', 'listen', 'watch'].map((kind) =>
            expect.objectContaining({ kind, engagedMs: 10000, source: 'watch:youtube:qa' })
        )
    );
    expect(new Set(send.mock.calls.map(([m]) => m.id)).size).toBe(3);
    request(-1);
    request(Number.NaN);
    a.binding.uniqueVideoSource = () => false;
    request(4000);
    expect(a.binding.seek.mock.calls).toEqual([[90], [2]]);
    expect(b.binding.seek).not.toHaveBeenCalled();
    expect(b.video.currentTime).toBe(5.421);
    for (const { video } of [a, b]) {
        expect(video.play).not.toHaveBeenCalled();
        expect(video.pause).not.toHaveBeenCalled();
    }
});

test('statistics never forwards a seek to two tabs with the same video URL', async () => {
    const videos = [1, 2].map((id) => ({
        id,
        src: 'file:///synthetic/same.mp4',
        subscribed: true,
        synced: true,
        loadedSubtitles: true,
    }));
    const relayed: number[] = [];
    const registry = {
        activeVideoElements: async () => videos,
        publishCommandToVideoElements: async (command: (v: unknown) => unknown) => {
            for (const v of videos) if (command({ ...v, tab: { id: v.id } })) relayed.push(v.id);
        },
    };
    const handler = new DictionaryHandler({} as any, registry as any);
    const request = async () => {
        handler.handle(
            {
                sender: handler.sender,
                message: {
                    command: 'dictionary-request-statistics-seek',
                    timestamp: 90000,
                    mediaId: videos[0].src,
                },
            } as any,
            {},
            jest.fn()
        );
        await new Promise((resolve) => setTimeout(resolve, 0));
    };
    await request();
    expect(relayed).toEqual([]);
    videos.pop();
    await request();
    expect(relayed).toEqual([1]);
});

const savedFixture = async () => {
    const { binding, video } = fixture();
    binding.saviCaptureController = { targetMetadata: () => ({ episodeId: 'youtube:qa' }) };
    binding._saviLanguageApplied = 'ja';
    binding._saviLanguageActive = true;
    const line = { start: 87542, end: 88741, text: 'private caption', track: 0 };
    binding.subtitleController.subtitles.push(line);
    const src = binding._registeredVideoSrc;
    const target = { id: 1, src, subscribed: true, synced: true, loadedSubtitles: true };
    const targets = [target];
    const session = jest.fn().mockResolvedValue({});
    const forward = jest.fn(
        async (_tab, message, _options) =>
            new Promise((resolve) => {
                if (!binding.listener(message, { id: browser.runtime.id }, resolve)) resolve(undefined);
            })
    );
    Object.assign(browser.runtime, { getURL: (suffix: string) => 'chrome-extension://savi-test' + suffix });
    Object.assign(browser, {
        storage: { session: { get: session } },
        tabs: { query: async () => [{ id: 1 }, { id: 2 }], sendMessage: forward },
    });
    const handler = new OpenSavedHandler({ activeVideoElements: async () => targets } as any);
    const point = await savedPoint('synthetic-owner', 'ja-JP', 'youtube:qa', line.start, line.end, line.text);
    const open = (url = '/sidepanel.html', mediaId: string | undefined = src) =>
        new Promise((resolve) => {
            handler.handle(
                { sender: handler.sender, message: { command: handler.command, point, mediaId } } as any,
                { id: 'savi-test', url: 'chrome-extension://savi-test' + url },
                resolve
            );
        });
    return { open, line, binding, video, forward, target, targets, session, point };
};

test.each([true, false])('Saved reopens the exact repeated line and preserves paused=%s', async (paused) => {
    const { open, video, binding, forward } = await savedFixture();
    video.paused = paused;
    expect(await open()).toEqual({ ok: true });
    expect(video.currentTime).toBe(87.542);
    expect(await open('/statistics-ui.html')).toEqual({ ok: true });
    expect(await open('/popup-ui.html')).toEqual({ ok: true });
    expect(binding.seek).toHaveBeenCalledTimes(1);
    expect(video.play).not.toHaveBeenCalled();
    expect(video.pause).not.toHaveBeenCalled();
    expect(forward).toHaveBeenCalledWith(1, expect.anything(), { frameId: 0 });
    expect(JSON.stringify(forward.mock.calls)).not.toMatch(/private caption|synthetic-owner|youtube:qa/);
});

test('Saved rejects untrusted surfaces, wrong videos, recording and multiple matches before dispatch', async () => {
    const { open, session, targets, target, forward } = await savedFixture();
    expect(await open('/options.html')).toEqual({ ok: false });
    expect(await open('/sidepanel.html', 'unrelated')).toEqual({ ok: false });
    session.mockImplementationOnce(async (key: string) => ({ [key]: { tabId: 1 } }));
    expect(await open()).toEqual({ ok: false });
    targets.push({ ...target, id: 2 });
    expect(await open('/statistics-ui.html')).toEqual({ ok: false });
    expect(forward).not.toHaveBeenCalled();
});

test.each([
    'owner',
    'language',
    'episode',
    'offset',
    'text',
    'translation',
    'ambiguous',
    'recording',
    'seekable',
    'switched',
])('Saved rejects a mismatched %s without changing the current video', async (kind) => {
    const { line, binding, open, video, point } = await savedFixture();
    if (kind === 'owner')
        Object.assign(point, await savedPoint('other', 'ja', 'youtube:qa', line.start, line.end, line.text));
    if (kind === 'language') binding._saviLanguageApplied = 'es';
    if (kind === 'episode') binding.saviCaptureController.targetMetadata = () => ({ episodeId: 'youtube:other' });
    if (kind === 'offset') line.end += 1;
    if (kind === 'text') line.text = 'edited';
    if (kind === 'translation') line.track = 1;
    if (kind === 'ambiguous') binding.subtitleController.subtitles.push({ ...line });
    if (kind === 'recording') binding.recordingMedia = true;
    if (kind === 'seekable') video.seekable.length = 0;
    if (kind === 'switched') binding._lastSyncedLocation = 'another-page';
    expect(await open()).toEqual({ ok: false });
    expect(video.currentTime).toBe(5.421);
    expect(binding.seek).not.toHaveBeenCalled();
});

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
