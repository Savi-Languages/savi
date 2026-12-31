import { setupAutoLoad, fixture, track } from './video-data-sync-controller.testFixtures';
import { VideoDataPickerPlayback } from './video-data-picker';
import SubtitleController from './subtitle-controller';
import { DisplayCueSelector } from './subtitle-cues';
import { defaultSettings } from '@/lib/settings';

setupAutoLoad();

test.each([undefined, 'fr_from_es', 'en_from_es'])(
    'auto-load requires a matching translation choice (saved %s)',
    async (saved) => {
        fixture.roamingResponse = { targetLanguage: 'es', nativeLanguage: 'en', openSubtitlesApiKey: '' };
        const primary = { ...track('editor', 'es', 'Spanish'), captionSource: 'creator' };
        const translated = {
            ...track('translation', 'en_from_es', 'English'),
            translationOf: primary.id,
            translatedLanguage: 'en',
            translationSourceLanguage: 'es',
            captionSource: 'creator',
        };
        const choices = saved ? ['es@creator', saved] : ['es@creator'];
        fixture.controller.lastLanguagesSynced = choices;
        fixture.controller._syncedData = { basename: 'Practice', subtitles: [primary, translated] };
        expect(await fixture.controller._trySaviAutoLoad()).toBe(true);
        expect(fixture.loadSubtitles.mock.calls[0][0]).toHaveLength(saved === 'en_from_es' ? 2 : 1);
        expect(fixture.controller.lastLanguagesSynced).toEqual(choices);
    }
);

test('a genuine second language stays available without a machine translation preference', async () => {
    fixture.roamingResponse = { targetLanguage: 'es', nativeLanguage: 'en', openSubtitlesApiKey: '' };
    fixture.controller._syncedData = {
        basename: 'Practice',
        subtitles: [track('creator', 'es', 'Spanish'), track('translated', 'en', 'English')],
    };
    expect(await fixture.controller._trySaviAutoLoad()).toBe(true);
    expect(fixture.loadSubtitles.mock.calls[0][0]).toHaveLength(2);
    expect(fixture.controller._context.subtitleController.translationTracks).toEqual(new Set([1]));
});

test('a profile without a saved translation display choice starts on pause', () => {
    expect(defaultSettings.saviTranslationDisplay).toBe('paused');
});

test.each(['playing', 'paused', 'navigated'])('closing the picker keeps the position when %s', (state) => {
    const video = document.createElement('video');
    video.currentTime = 43.25;
    Object.defineProperty(video, 'paused', { value: state === 'paused' });
    const context = {
        video,
        pause: jest.fn(),
        play: jest.fn(),
        subtitleController: {},
        mobileVideoOverlayController: {},
        keyBindings: { bind: jest.fn(), unbind: jest.fn() },
    };
    const picker = new VideoDataPickerPlayback(context as any, jest.fn());
    const before = location.href;
    try {
        picker.prepareShow();
        video.dispatchEvent(new Event('play'));
        expect(context.pause).toHaveBeenCalledTimes(2);
        if (state === 'navigated') history.replaceState(null, '', '?different-video');
        picker.hideAndResume();
        video.dispatchEvent(new Event('play'));
        expect(context.pause).toHaveBeenCalledTimes(2);
        expect(video.currentTime).toBe(43.25);
        expect(context.play).toHaveBeenCalledTimes(state === 'playing' ? 1 : 0);
    } finally {
        history.replaceState(null, '', before);
    }
});

test('pause and resume redraw the same cue without seeking, losing files or changing capture', () => {
    jest.useFakeTimers();
    const video = { currentTime: 43.25, paused: false };
    const showing = [0, 1, 2].map((track) => ({ track, index: track, text: String(track) }));
    const presentation = {
        renderSubtitles: jest.fn(),
        hideSubtitles: jest.fn(),
        refreshCachedHtmlWindow: jest.fn(),
        dispose: jest.fn(),
    };
    const controller = Object.assign(Object.create(SubtitleController.prototype), {
        context: { video },
        presentation,
        cueSelector: new DisplayCueSelector(),
        _displaySubtitles: true,
        saviTranslationDisplay: 'paused',
        translationTracks: new Set([1]),
        disabledSubtitleTracks: {},
        seekableSubtitleCollection: { subtitlesAt: () => ({}) },
        subtitleAnnotations: {
            bind: jest.fn(),
            unbind: jest.fn(),
            subtitles: showing,
            subtitlesIn: () => showing,
            subtitlesAt: () => ({ showing }),
        },
    });
    const check = (indices: number[]) => {
        jest.advanceTimersByTime(100);
        expect(presentation.renderSubtitles.mock.calls.at(-1)?.[0]).toEqual(indices.map((i) => showing[i]));
        expect(controller.subtitles).toEqual(showing);
        expect(video.currentTime).toBe(43.25);
    };
    try {
        controller.bind();
        check([0, 2]);
        video.paused = true;
        check([0, 1, 2]);
        controller.saviTranslationDisplay = 'off';
        check([0, 2]);
        controller.saviTranslationDisplay = 'always';
        video.paused = false;
        check([0, 1, 2]);
        controller.saviTranslationDisplay = 'paused';
        check([0, 2]);
        controller.immersionHideSubtitles = true;
        video.paused = true;
        jest.advanceTimersByTime(100);
        expect(presentation.hideSubtitles).toHaveBeenCalled();
        controller.immersionHideSubtitles = false;
        controller.displaySubtitles = false;
        jest.advanceTimersByTime(100);
        expect(presentation.hideSubtitles).toHaveBeenCalledTimes(2);
        controller.displaySubtitles = true;
        controller.disabledSubtitleTracks[1] = true;
        check([0, 2]);
    } finally {
        controller.unbind();
        jest.useRealTimers();
    }
});

test('translation display follows successful downloads and leaves local files alone', async () => {
    const subtitles = [
        { ...track('creator', 'ja', 'Japanese'), captionSource: 'creator' },
        { ...track('en', 'en_from_ja', 'English'), translationOf: 'creator' },
        { ...track('file', 'es', 'Spanish'), localFile: true },
    ];
    const controller = fixture.controller;
    controller._syncedData = { basename: 'Practice', subtitles };
    controller._subtitlesForUrl = jest.fn().mockResolvedValue([{ name: 'Practice.vtt', base64: '' }]);
    expect(await controller._syncData(subtitles)).toBe(true);
    expect(controller._context.subtitleController.translationTracks).toEqual(new Set([1]));
    controller._subtitlesForUrl
        .mockResolvedValueOnce([{ name: 'Japanese.vtt', base64: '' }])
        .mockResolvedValueOnce(undefined);
    expect(await controller._syncData(subtitles)).toBe(true);
    expect(controller._context.subtitleController.translationTracks).toEqual(new Set());
    expect(await controller._syncData([subtitles[2]])).toBe(true);
    expect(controller._context.subtitleController.translationTracks).toEqual(new Set());
});
