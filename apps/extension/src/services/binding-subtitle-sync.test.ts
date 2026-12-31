jest.mock('./i18n', () => ({ i18nInit: jest.fn() }));
jest.mock('./pages', () => ({ currentPageDelegate: jest.fn() }));
jest.mock('./update-alert', () => ({ shouldShowUpdateAlert: async () => false }));
jest.mock('./build-flags', () => ({ isFirefoxBuild: false }));
jest.mock('../savi/account', () => ({ daemonCredentials: jest.fn() }));
jest.mock('@/lib/subtitle-reader', () => ({ SubtitleReader: jest.fn() }));

(globalThis as any).browser = {
    storage: { local: { get: jest.fn(), set: jest.fn() } },
    runtime: { getURL: (path: string) => path, sendMessage: jest.fn(), onMessage: { addListener: jest.fn() } },
};

import Binding from './binding';
import { subscribeCommands } from './binding/messages';
import { updateSubtitles } from './binding/language';
import { SubtitleLanguageContext } from '@/savi/subtitles/subtitle-language-context';
import { SubtitleListPreference } from '@/lib/settings';
import { SubtitleReader } from '@/lib/subtitle-reader';

const makeBinding = (streamingSubtitleListPreference: SubtitleListPreference) => {
    const binding = Object.create(Binding.prototype) as any;
    Object.assign(binding, {
        settings: { get: jest.fn().mockResolvedValue({ streamingSubtitleListPreference }) },
        _subtitleLanguageContext: { begin: jest.fn() },
        _updateSubtitles: jest.fn(),
    });
    return binding;
};

beforeEach(() => {
    jest.clearAllMocks();
});

it.each([true, false])(
    'reattaches the live track selection and playhead without controlling playback (paused=%s)',
    (paused) => {
        const binding = makeBinding(SubtitleListPreference.app);
        const video = Object.freeze({ paused, currentTime: 5.421, duration: 120, playbackRate: 1.25 });
        const subtitleController = {
            subtitles: [{ text: 'synthetic', start: 5000, end: 6000, track: 0 }],
            subtitleFileNames: ['one.vtt', 'two.vtt'],
            translationTracks: new Set([1]),
        };
        Object.assign(binding, {
            _registeredVideoSrc: 'selected',
            video,
            subtitleController,
            dictionary: { onRequestStatisticsSeek: jest.fn(), onRequestStatisticsMineSentences: jest.fn() },
            play: jest.fn(),
            pause: jest.fn(),
            seek: jest.fn(),
        });
        subscribeCommands(binding);
        const reply = jest.fn();
        const send = (command: string, src = 'selected') =>
            binding.listener(
                {
                    sender: 'asbplayer-extension-to-video',
                    src,
                    message: { command },
                },
                {},
                reply
            );
        send('request-subtitles', 'unrelated');
        expect(reply).not.toHaveBeenCalled();
        send('request-subtitles');
        send('init');
        expect(reply).toHaveBeenCalledWith({
            subtitles: subtitleController.subtitles,
            subtitleFileNames: ['one.vtt', 'two.vtt'],
        });
        expect(browser.runtime.sendMessage).toHaveBeenCalledWith({
            sender: 'asbplayer-video',
            src: 'selected',
            message: expect.objectContaining({ command: 'ready', ...video }),
        });
        expect(subtitleController.translationTracks).toEqual(new Set([1]));
        expect(binding.seek).not.toHaveBeenCalled();
        expect(binding.pause).not.toHaveBeenCalled();
        expect(binding.play).not.toHaveBeenCalled();
    }
);

it('attaches translations only to matching companion replies, including repeated replies', async () => {
    const binding = makeBinding(SubtitleListPreference.app);
    Object.assign(binding, {
        video: { paused: false },
        _playModes: new Set(),
        togglePlayMode: jest.fn(),
        _subtitleLanguageContext: new SubtitleLanguageContext(),
        mobileVideoOverlayController: { updateModel: jest.fn() },
        subtitleController: { translationTracks: new Set([2]), cacheHtml: jest.fn(), showLoadedMessage: jest.fn() },
    });
    const names = ['Spanish.vtt', 'English.vtt'];
    const files = names.map((name) =>
        Object.assign(new File([], name), { arrayBuffer: async () => new ArrayBuffer(0) })
    );
    expect(await binding.loadSubtitles(files, false, undefined, 'es', () => true, new Set([1]))).toBe(true);
    expect(binding.subtitleController.translationTracks).toEqual(new Set([2]));
    const reply = (files: string[]) => {
        updateSubtitles(binding, [], files);
        return binding.subtitleController.translationTracks;
    };
    expect(reply([...names].reverse())).toEqual(new Set());
    expect(reply(names)).toEqual(new Set([1]));
    expect(reply([...names])).toEqual(new Set([1]));
    expect(reply(['manual.srt'])).toEqual(new Set());
    expect(reply(names)).toEqual(new Set());
});

it('discards parsed subtitles if the source changed during local parsing', async () => {
    const binding = makeBinding(SubtitleListPreference.noSubtitleList);
    let current = true;
    const parse = jest.fn(async () => {
        current = false;
        return [];
    });
    (SubtitleReader as jest.Mock).mockImplementation(() => ({ subtitles: parse }));

    const files = [new File([], 'old.srt')];
    expect(await binding.loadSubtitles(files, false, undefined, 'es', () => current)).toBe(false);
    expect(parse).toHaveBeenCalledWith(files, false);
    expect(binding._updateSubtitles).not.toHaveBeenCalled();
    expect(binding._subtitleLanguageContext.begin).not.toHaveBeenCalled();
    expect(browser.runtime.sendMessage).not.toHaveBeenCalled();
});

it('discards an app sync if the source changed while serializing its files', async () => {
    const binding = makeBinding(SubtitleListPreference.app);
    let current = true;
    const file = Object.assign(new File([], 'old.srt'), {
        arrayBuffer: jest.fn(async () => {
            current = false;
            return new ArrayBuffer(0);
        }),
    });

    expect(await binding.loadSubtitles([file], false, undefined, 'es', () => current)).toBe(false);
    expect(file.arrayBuffer).toHaveBeenCalledTimes(1);
    expect(binding._subtitleLanguageContext.begin).not.toHaveBeenCalled();
    expect(browser.runtime.sendMessage).not.toHaveBeenCalled();
});
