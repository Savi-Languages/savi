jest.mock('./i18n', () => ({ i18nInit: jest.fn() }));
jest.mock('./pages', () => ({ currentPageDelegate: jest.fn() }));
jest.mock('./build-flags', () => ({ isFirefoxBuild: false }));
jest.mock('@/lib/subtitle-reader', () => ({}));
jest.mock('../savi/account', () => ({ daemonCredentials: jest.fn() }));
(globalThis as any).browser = {
    storage: { local: { get: jest.fn(), set: jest.fn() } },
    runtime: { getURL: (path: string) => path, sendMessage: jest.fn() },
};
import { VideoBinding } from './binding/VideoBinding';
import BulkExportController from '../features/mining/bulk-export-controller';
import { bindVideo } from './binding/lifecycle';
import { copySubtitle, rerecord, toggleRecordingMedia } from './binding/mining';
import { RecordingState } from './binding/recording';
import { AnkiUiSavedState, PostMineAction } from '@/lib';

function setup(readyState = 2) {
    const video = document.createElement('video');
    Object.defineProperty(video, 'readyState', { value: readyState });
    const play = jest.spyOn(video, 'play').mockResolvedValue(undefined);
    jest.spyOn(video, 'pause').mockImplementation(() => undefined);
    const skip = jest.fn();
    const binding: VideoBinding = Object.assign(Object.create(VideoBinding.prototype), {
        video,
        _bind: jest.fn(),
        saviTargetController: { skipPrewatchCard: skip, stop: jest.fn() },
    });
    const emit = (type: string) => video.dispatchEvent(new Event(type));
    const blocked = () => {
        play.mockRejectedValueOnce(new Error('buffering'));
        return binding.play(true);
    };
    return { video, binding, play, skip, blocked, emit };
}

afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
});

it('retries a buffered subtitle resume once and keeps initial binding readiness independent', async () => {
    const { binding, play, skip, blocked, emit } = setup();
    bindVideo(binding);
    const pending = blocked();
    await Promise.resolve();
    emit('canplay');
    await pending;
    emit('canplay');
    expect(binding._bind).toHaveBeenCalledTimes(1);
    expect(play).toHaveBeenCalledTimes(2);
    expect(skip).toHaveBeenCalledTimes(1);
});

it('keeps successful and fully buffered requests free of retries', async () => {
    const { binding, play, skip, blocked, emit } = setup(4);
    await binding.play();
    expect(skip).not.toHaveBeenCalled();
    await blocked();
    emit('canplay');
    expect(play).toHaveBeenCalledTimes(2);
});

it.each(['pause', 'seeking', 'emptied', 'error', 'ended', 'play'])(
    'does not override a later %s event when the buffer fills',
    async (event) => {
        const { play, blocked, emit } = setup();
        const pending = blocked();
        await Promise.resolve();
        emit(event);
        emit('canplay');
        await pending;
        expect(play).toHaveBeenCalledTimes(1);
    }
);

it.each(['pause', 'seek'])('cancels synchronously on %s even before the first rejection arrives', async (action) => {
    const { binding, play, blocked, emit } = setup();
    const pending = blocked();
    if (action === 'pause') binding.pause();
    else binding.seek(2);
    await Promise.resolve();
    emit('canplay');
    await pending;
    expect(play).toHaveBeenCalledTimes(1);
});

it('a fresh request supersedes a waiting retry while preserving the initial binding listener', async () => {
    const { binding, play, blocked, emit } = setup();
    bindVideo(binding);
    const pending = blocked();
    await Promise.resolve();
    await binding.play();
    emit('canplay');
    await pending;
    expect(binding._bind).toHaveBeenCalledTimes(1);
    expect(play).toHaveBeenCalledTimes(2);
});

it('does not start overlapping retry loops or continue after a pause inside a retry', async () => {
    const { binding, play, blocked, emit } = setup();
    const pending = blocked();
    await Promise.resolve();
    play.mockImplementationOnce(async () => {
        binding.pause();
        throw new Error('interrupted');
    });
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    emit('canplay');
    emit('canplay');
    await pending;
    expect(play).toHaveBeenCalledTimes(2);
});

it('settles a lost readiness signal and ignores a much later canplay', async () => {
    jest.useFakeTimers();
    const { play, blocked, emit } = setup();
    const done = jest.fn();
    const pending = blocked().then(done);
    await Promise.resolve();
    await jest.advanceTimersByTimeAsync(10500);
    expect(done).toHaveBeenCalledTimes(1);
    emit('canplay');
    await pending;
    expect(play).toHaveBeenCalledTimes(1);
});

it('drops the retry on unbind even though readiness has its own listener', async () => {
    const { binding, play, blocked, emit } = setup();
    const stub = { unbind: jest.fn(), stop: jest.fn(), destroy: jest.fn() };
    for (const name of [
        'saviCaptureController',
        'saviWatchInterest',
        'saviHoverPause',
        'saviHoverDictionary',
        'saviGlossController',
        'saviGlossHover',
        'saviEncounterReporter',
        'saviDaemonBanner',
        'saviEngagementReporter',
        'saviInteractionClock',
        'saviControlsClearance',
        'saviLanguageHush',
        'subtitleController',
        'dragController',
        'keyBindings',
        'videoDataSyncController',
        'mobileVideoOverlayController',
        'mobileGestureController',
        'notificationController',
        'ankiUiController',
        'bulkExportController',
    ])
        Object.assign(binding, { [name]: stub });
    bindVideo(binding);
    const pending = blocked();
    await Promise.resolve();
    binding.unbind();
    emit('canplay');
    await pending;
    expect(binding._bind).not.toHaveBeenCalled();
    expect(play).toHaveBeenCalledTimes(1);
});

it('waits for playback to actually start when the requested seek is still being delivered', async () => {
    const { video, binding, play, emit } = setup();
    Object.defineProperty(video, 'seeking', { value: true });
    let started!: () => void;
    play.mockImplementationOnce(() => new Promise<void>((resolve) => (started = resolve)));
    const done = jest.fn();
    const result = binding.play(true).then(done);
    emit('seeking');
    emit('play');
    await Promise.resolve();
    await Promise.resolve();
    expect(done).not.toHaveBeenCalled();
    started();
    await result;
    expect(play).toHaveBeenCalledTimes(1);
});

it('keeps a retry bound to the requested seek, then stops on a new seek', async () => {
    const { video, play, blocked, emit } = setup();
    Object.defineProperty(video, 'seeking', { value: true });
    const pending = blocked();
    await Promise.resolve();
    emit('seeking');
    emit('seeked');
    video.currentTime = 8;
    emit('seeking');
    emit('canplay');
    await pending;
    expect(play).toHaveBeenCalledTimes(1);
});

function recording() {
    const fixture = setup();
    const { binding } = fixture;
    const send = jest.fn();
    (globalThis as any).browser.runtime.sendMessage = send;
    const cue = { text: '猫', start: 1000, end: 2000, originalStart: 1000, originalEnd: 2000, track: 0 };
    const show = jest.fn();
    Object.assign(binding, {
        recordingState: RecordingState.notRecording,
        recordMedia: true,
        audioPaddingStart: 0,
        audioPaddingEnd: 0,
        imageDelay: 0,
        url: () => 'https://example.test/video',
        subtitleController: { subtitles: [cue] },
        controlsController: { show, hide: jest.fn() },
        notificationController: { hide: jest.fn() },
        mobileVideoOverlayController: {},
    });
    const run = (mode: string) => {
        if (mode === 'clip')
            return copySubtitle(binding, {
                command: 'copy-subtitle',
                subtitle: cue,
                surroundingSubtitles: [cue],
                postMineAction: PostMineAction.none,
            });
        if (mode === 'retake') return rerecord(binding, 1000, 2000, {} as AnkiUiSavedState);
        return toggleRecordingMedia(binding, PostMineAction.none);
    };
    return { ...fixture, send, run, show };
}

it.each(['clip', 'record', 'retake'])('keeps a requested %s when buffering resolves normally', async (mode) => {
    const { play, run, emit, binding, send } = recording();
    play.mockRejectedValueOnce(new Error('buffering'));
    const pending = run(mode);
    await Promise.resolve();
    emit('canplay');
    await pending;
    expect(play).toHaveBeenCalledTimes(2);
    expect(binding.recordingState).toBe(RecordingState.requested);
    expect(send).toHaveBeenCalledTimes(1);
});

it.each(['clip', 'record', 'retake'])(
    'cancels a pending %s on manual pause without sending a recording command',
    async (mode) => {
        const { play, run, emit, binding, send } = recording();
        play.mockRejectedValueOnce(new Error('buffering'));
        const pending = run(mode);
        await Promise.resolve();
        binding.pause();
        emit('canplay');
        await pending;
        expect(send).not.toHaveBeenCalled();
        expect(binding.recordingState).toBe(RecordingState.notRecording);
        expect(binding.recordingMediaStartedTimestamp).toBeUndefined();
        await run(mode);
        expect(send).toHaveBeenCalledTimes(1);
    }
);

it('restores hidden controls when a clean screenshot was pending with the recording', async () => {
    const { play, run, emit, binding, send, show } = recording();
    Object.assign(binding, { cleanScreenshot: true, takeScreenshot: true });
    play.mockRejectedValueOnce(new Error('buffering'));
    const pending = run('clip');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(play).toHaveBeenCalledTimes(1);
    expect(binding.subtitleController.forceHideSubtitles).toBe(true);
    binding.pause();
    emit('canplay');
    await pending;
    expect(show).toHaveBeenCalledTimes(1);
    expect(binding.subtitleController.forceHideSubtitles).toBe(false);
    expect(binding.mobileVideoOverlayController.forceHide).toBe(false);
    expect(send).not.toHaveBeenCalled();
});

it('ignores an old pause event when the new play has already cleared paused', async () => {
    const { video, run, emit, send, binding } = recording();
    Object.defineProperty(video, 'paused', { value: false });
    const pending = run('clip');
    emit('pause');
    await pending;
    expect(send).toHaveBeenCalledTimes(1);
    expect(binding.recordingState).toBe(RecordingState.requested);
});

it('settles an interrupted in-flight play without starting a clip on its late resolution', async () => {
    const { play, run, send, binding } = recording();
    let started!: () => void;
    play.mockImplementationOnce(() => new Promise<void>((resolve) => (started = resolve)));
    const pending = run('clip');
    binding.pause();
    started();
    await pending;
    expect(send).not.toHaveBeenCalled();
    expect(binding.recordingMedia).toBe(false);
});

it('exhausts three attempts once and lets a subsequent clip try again', async () => {
    jest.useFakeTimers();
    const { play, run, emit, binding, send } = recording();
    play.mockRejectedValue(new Error('interrupted'));
    const pending = run('clip');
    await Promise.resolve();
    emit('canplay');
    emit('canplay');
    await pending;
    emit('canplay');
    expect(play).toHaveBeenCalledTimes(4);
    expect(send).not.toHaveBeenCalled();
    expect(binding.recordingMedia).toBe(false);
    expect(jest.getTimerCount()).toBe(0);
    play.mockResolvedValue(undefined);
    await run('clip');
    expect(send).toHaveBeenCalledTimes(1);
});

it('keeps playback on the site bridge and leaves no buffered retry on that video', async () => {
    const { binding, play, emit } = setup();
    const bridge = jest.fn(() => emit('playing'));
    document.addEventListener('asbplayer-netflix-play', bridge);
    document.dispatchEvent(new CustomEvent('asbplayer-netflix-enabled', { detail: true }));
    try {
        await binding.play(true);
        emit('canplay');
        expect(bridge).toHaveBeenCalledTimes(1);
        expect(play).not.toHaveBeenCalled();
    } finally {
        document.dispatchEvent(new CustomEvent('asbplayer-netflix-enabled', { detail: false }));
        document.removeEventListener('asbplayer-netflix-play', bridge);
    }
});

it('bounds the initial play wait and releases the recording without a late send', async () => {
    jest.useFakeTimers();
    const { play, run, binding, send } = recording();
    let started!: () => void;
    play.mockImplementationOnce(() => new Promise<void>((resolve) => (started = resolve)));
    const pending = run('record');
    await jest.advanceTimersByTimeAsync(10500);
    expect(binding.recordingMedia).toBe(false);
    started();
    await pending;
    expect(send).not.toHaveBeenCalled();
});

function bulk() {
    const fixture = recording();
    const { binding, send } = fixture;
    send.mockResolvedValue(undefined);
    Object.assign(binding.subtitleController, {
        currentSubtitle: () => [],
        surroundingSubtitlesCountRadius: 2,
        surroundingSubtitlesTimeRadius: 5000,
    });
    const controller = new BulkExportController(binding);
    const commands = () => send.mock.calls.map(([request]) => request.message.command);
    return { ...fixture, controller, commands };
}

it('ends a bulk run on a manual interruption, keeps the newer playback and allows a restart', async () => {
    const { play, controller, emit, commands, video } = bulk();
    play.mockRejectedValueOnce(new Error('buffering'));
    await controller.start();
    emit('seeking');
    emit('canplay');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(commands()).toEqual(['bulk-export-started', 'bulk-export-cancelled']);
    expect(video.pause).not.toHaveBeenCalled();
    await controller.start();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(commands().slice(2)).toEqual(['bulk-export-started', 'record-media-and-forward-subtitle']);
});

it('isolates a failed request from a new bulk run after explicit cancel', async () => {
    const { controller, binding, commands, video } = bulk();
    let reject!: (error: Error) => void;
    jest.spyOn(binding, 'copySubtitleForBulk').mockImplementationOnce(
        () => new Promise((_resolve, fail) => (reject = fail))
    );
    await controller.start();
    await controller.cancel();
    await controller.start();
    reject(new Error('late failure'));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(commands()).toEqual([
        'bulk-export-started',
        'bulk-export-cancelled',
        'bulk-export-started',
        'record-media-and-forward-subtitle',
    ]);
    expect(video.pause).toHaveBeenCalledTimes(1);
});

it('also releases a failed bulk run if the recording request rejects', async () => {
    const { controller, binding, commands, video } = bulk();
    jest.spyOn(binding, 'copySubtitleForBulk').mockRejectedValueOnce(new Error('unavailable'));
    await controller.start();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(commands()).toEqual(['bulk-export-started', 'bulk-export-cancelled']);
    expect(video.pause).not.toHaveBeenCalled();
});
