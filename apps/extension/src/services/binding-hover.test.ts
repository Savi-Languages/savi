jest.mock('./i18n', () => ({ i18nInit: jest.fn() }));
jest.mock('./pages', () => ({ currentPageDelegate: jest.fn() }));
jest.mock('./build-flags', () => ({ isFirefoxBuild: false }));
jest.mock('@/lib/subtitle-reader', () => ({}));
jest.mock('../savi/account', () => ({ daemonCredentials: jest.fn() }));
(globalThis as any).browser = {
    storage: { local: { get: jest.fn(), set: jest.fn() } },
    runtime: { getURL: (path: string) => path },
};
import Binding from './binding';
import { createHoverPause } from './binding/mediaEvents';
import { SaviHoverDictionary } from '../savi/lookup/hover-dict';
import { SaviHoverPause } from '../savi/playback/hover-pause';
import { PauseOnHoverMode } from '@/lib/settings';

it('binding defers an actual subtitle mousemove to the line-end hold and clears hover ownership on play', async () => {
    jest.useFakeTimers();
    const beforeUnload: EventListener[] = [];
    const pageHide: EventListener[] = [];
    const addWindow = window.addEventListener.bind(window);
    jest.spyOn(window, 'addEventListener').mockImplementation((type: string, listener: any, options?: any) => {
        if (type === 'beforeunload') beforeUnload.push(listener);
        if (type === 'pagehide') pageHide.push(listener);
        addWindow(type, listener, options);
    });
    (globalThis as any).browser = { runtime: { sendMessage: jest.fn(), onMessage: { addListener: jest.fn() } } };
    const video = document.createElement('video');
    let paused = false;
    Object.defineProperty(video, 'paused', { get: () => paused });
    video.currentTime = 1;
    const cues = [{ text: '猫', start: 0, end: 2000, track: 0 }];
    const pause = jest.fn(() => {
        paused = true;
        video.dispatchEvent(new Event('pause'));
    });
    const hover = new SaviHoverPause({
        video,
        subtitles: () => cues,
        enabled: () => true,
        overPopup: () => false,
        pause,
        play: jest.fn(),
    });
    const binding = Object.create(Binding.prototype) as any;
    Object.assign(binding, {
        video,
        _playModes: new Set(),
        hasPageScript: false,
        subtitleController: {},
        dictionary: { onRequestStatisticsSeek: jest.fn(), onRequestStatisticsMineSentences: jest.fn() },
        hoveredToken: { handleMouseOver: jest.fn() },
        saviHoverPause: hover,
        saviHoverDictionary: { isOverHoverSurface: () => false },
        pauseOnHoverMode: PauseOnHoverMode.inAndOut,
        pause,
    });
    const line = document.createElement('span');
    line.className = 'asbplayer-subtitle-text';
    line.dataset.track = '0';
    line.textContent = '猫';
    document.body.appendChild(line);
    try {
        binding._subscribe();
        await hover.start();
        line.addEventListener('mousemove', binding.subtitleController.onMouseOver);
        line.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));
        expect(pause).not.toHaveBeenCalled();
        video.currentTime = 2;
        jest.advanceTimersByTime(100);
        expect(pause).toHaveBeenCalledTimes(1);
        expect(hover.hasOwnedPause).toBe(true);
        paused = false;
        video.dispatchEvent(new Event('play'));
        expect(hover.hasOwnedPause).toBe(false);
    } finally {
        hover.stop();
        clearInterval(binding.heartbeatInterval);
        for (const listener of beforeUnload) window.removeEventListener('beforeunload', listener);
        for (const listener of pageHide) window.removeEventListener('pagehide', listener);
        line.remove();
        jest.restoreAllMocks();
        jest.useRealTimers();
    }
});

it.each(['timed', 'fallback'])('retains a pending word tap through mouseout with %s hover', async (mode) => {
    await withHover(mode === 'timed', async ({ dict, video, play }) => {
        let complete!: (value: unknown) => void;
        jest.spyOn(dict, '_lookupDict').mockReturnValueOnce(
            new Promise((resolve) => {
                complete = resolve;
            })
        );
        const request = dict._openWordDetail('猫', { token: { text: '猫', lemma: '猫' }, start: 0, end: 1 });
        move(document.body);
        jest.advanceTimersByTime(100);
        complete({ entries: [], kanji: [] });
        await request;
        expect(play).not.toHaveBeenCalled();
        expect(dict.panelOpen).toBe(true);
        expect(video.paused).toBe(true);
        jest.advanceTimersByTime(100);
        expect(play).not.toHaveBeenCalled();
        dict._onPanelClosed();
        jest.advanceTimersByTime(100);
        move(document.body);
        expect(play).toHaveBeenCalledTimes(1);
    });
});

it.each(['timed', 'fallback'])('releases a %s pause if a tap cannot resolve a word', async (mode) => {
    await withHover(mode === 'timed', async ({ dict, line, play }) => {
        let complete!: (tokens: unknown[]) => void;
        jest.spyOn(dict, '_tokenize').mockReturnValueOnce(
            new Promise((resolve) => {
                complete = resolve;
            })
        );
        const request = dict._openWordDetailAt(line, '猫', 0, 0);
        move(document.body);
        expect(play).not.toHaveBeenCalled();
        complete([]);
        await request;
        jest.advanceTimersByTime(100);
        expect(play).toHaveBeenCalledTimes(1);
    });
});

it.each(['timed', 'fallback'])('forgets a %s pause after seeking', async (mode) => {
    await withHover(mode === 'timed', async ({ video, play }) => {
        video.dispatchEvent(new Event('seeking'));
        move(document.body);
        jest.advanceTimersByTime(100);
        expect(play).not.toHaveBeenCalled();
    });
});

it.each(['timed', 'fallback'])('does not resume a replacement source during a %s lookup', async (mode) => {
    await withHover(mode === 'timed', async ({ dict, video, play }) => {
        let complete!: (value: unknown) => void;
        jest.spyOn(dict, '_lookupDict').mockReturnValueOnce(
            new Promise((resolve) => {
                complete = resolve;
            })
        );
        const request = dict._openWordDetail('猫', { token: { text: '猫', lemma: '猫' }, start: 0, end: 1 });
        move(document.body);
        expect(play).not.toHaveBeenCalled();
        video.dispatchEvent(new Event('emptied'));
        jest.advanceTimersByTime(100);
        complete({ entries: [], kanji: [] });
        await request;
        expect(dict.studyOpen).toBe(false);
        expect(play).not.toHaveBeenCalled();
    });
});

it.each(['timed', 'fallback'])('uses the current top-layer popup target during a %s hold', async (mode) => {
    await withHover(mode === 'timed', async ({ dict, play }) => {
        // The hover controller subscribes before dictionary tracking.
        dict.start();
        const popup = document.createElement('div');
        const button = document.createElement('button');
        popup.append(button);
        document.body.append(popup);
        dict._popup = popup;
        try {
            move(button);
            expect(play).not.toHaveBeenCalled();
            move(document.body);
            expect(play).toHaveBeenCalledTimes(1);
        } finally {
            popup.remove();
        }
    });
});

function move(target: EventTarget) {
    target.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));
}

async function withHover(
    timed: boolean,
    check: (ctx: { video: HTMLVideoElement; dict: any; play: jest.Mock; line: HTMLElement }) => Promise<void>
) {
    jest.useFakeTimers();
    const listeners: [string, EventListener][] = [];
    const add = window.addEventListener.bind(window);
    jest.spyOn(window, 'addEventListener').mockImplementation((type: string, listener: any, options?: any) => {
        if (type === 'beforeunload' || type === 'pagehide') listeners.push([type, listener]);
        add(type, listener, options);
    });
    (globalThis as any).browser = {
        runtime: { sendMessage: jest.fn().mockResolvedValue({}), onMessage: { addListener: jest.fn() } },
    };
    const video = document.createElement('video');
    let paused = false;
    Object.defineProperty(video, 'paused', { get: () => paused });
    video.currentTime = 1;
    const cues = timed ? [{ text: '猫', start: 0, end: 2000, track: 0 }] : [];
    const play = jest.fn(() => {
        paused = false;
        video.dispatchEvent(new Event('play'));
    });
    const pause = jest.fn(() => {
        paused = true;
        video.dispatchEvent(new Event('pause'));
    });
    const dict = new SaviHoverDictionary(
        () => video,
        () => cues as any
    ) as any;
    // A top-layer popup over a fullscreen video is absent from this result.
    const hit = Object.getOwnPropertyDescriptor(document, 'elementFromPoint');
    Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: () => document.body });
    const binding = Object.assign(Object.create(Binding.prototype), {
        video,
        play,
        pause,
        _playModes: new Set(),
        hasPageScript: false,
        _saviLanguageActive: true,
        subtitleController: { subtitles: cues },
        hoveredToken: { handleMouseOver: jest.fn() },
        dictionary: { onRequestStatisticsSeek: jest.fn(), onRequestStatisticsMineSentences: jest.fn() },
        saviHoverDictionary: dict,
        pauseOnHoverMode: PauseOnHoverMode.inAndOut,
    });
    const hover = (binding.saviHoverPause = createHoverPause(binding));
    const line = document.createElement('span');
    line.className = 'asbplayer-subtitle-text';
    line.dataset.track = '0';
    line.textContent = '猫';
    document.body.appendChild(line);
    try {
        binding._subscribe();
        hover.start();
        line.addEventListener('mousemove', binding.subtitleController.onMouseOver);
        move(line);
        if (timed) {
            expect(pause).not.toHaveBeenCalled();
            video.currentTime = 2;
            jest.advanceTimersByTime(100);
        }
        expect(pause).toHaveBeenCalledTimes(1);
        await check({ video, dict, play, line });
    } finally {
        hover.stop();
        dict._wordPanel?.destroy();
        dict.stop();
        if (hit) Object.defineProperty(document, 'elementFromPoint', hit);
        else Reflect.deleteProperty(document, 'elementFromPoint');
        clearInterval(binding.heartbeatInterval);
        for (const [event, listener] of listeners) window.removeEventListener(event, listener);
        line.remove();
        jest.restoreAllMocks();
        jest.useRealTimers();
    }
}
