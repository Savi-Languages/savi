import { AutoPausePreference, PlayMode, IndexedSubtitleModel } from '@/lib';
import PlayModeManager from '@/player/services/play-mode-manager';
import { isTrackSeekable } from '@/lib/settings';
import { SubtitleSlice } from '@/lib/subtitle-collection';
import { seekWithNudge } from '@/lib/util';
import { replayFrom } from '../../savi/playback/replay';
import type { VideoBinding } from './VideoBinding';

let netflix = false;
document.addEventListener('asbplayer-netflix-enabled', (e) => {
    netflix = (e as CustomEvent).detail;
});
document.dispatchEvent(new CustomEvent('asbplayer-query-netflix'));

export function togglePlayMode(binding: VideoBinding, targetMode: PlayMode) {
    const manager = new PlayModeManager(binding._playModes);
    const newModes = manager.toggle(targetMode);
    const { added, removed } = PlayModeManager.getModeChanges(binding._playModes, newModes);

    for (const mode of removed) {
        const showNotif = mode === targetMode && targetMode !== PlayMode.normal;
        disablePlayMode(binding, mode, newModes, showNotif);
    }

    for (const mode of added) {
        enablePlayMode(binding, mode);
    }

    binding._playModes = newModes;
    binding.mobileVideoOverlayController.updateModel();
}

function disablePlayMode(binding: VideoBinding, mode: PlayMode, newModes: Set<PlayMode>, showNotif: boolean) {
    switch (mode) {
        case PlayMode.autoPause:
            binding.subtitleController.autoPauseContext.onStartedShowing = undefined;
            if (newModes.has(PlayMode.repeat)) {
                binding.subtitleController.autoPauseContext.onWillStopShowing = (subtitle) => {
                    if (!isTrackSeekable(binding.seekableTracks, subtitle.track)) {
                        return;
                    }
                    binding._resetPendingAutoRepeatTargetTimestamp();
                    binding.seek(subtitle.start / 1000);
                };
            } else {
                binding.subtitleController.autoPauseContext.onWillStopShowing = undefined;
            }

            if (showNotif) binding.subtitleController.notification('info.disabledAutoPause');
            break;
        case PlayMode.condensed:
            binding.subtitleController.onNextSeekableToShow = undefined;

            if (showNotif) binding.subtitleController.notification('info.disabledCondensedPlayback');
            break;
        case PlayMode.fastForward:
            binding.subtitleController.onSeekableSlice = undefined;
            binding.video.playbackRate = 1;

            if (showNotif) binding.subtitleController.notification('info.disabledFastForwardPlayback');
            break;
        case PlayMode.repeat:
            if (newModes.has(PlayMode.autoPause)) {
                binding.subtitleController.autoPauseContext.onWillStopShowing = () => {
                    if (binding.recordingMedia || binding.autoPausePreference !== AutoPausePreference.atEnd) {
                        return;
                    }

                    binding.pause();
                };
            } else {
                binding.subtitleController.autoPauseContext.onWillStopShowing = undefined;
            }

            if (showNotif) binding.subtitleController.notification('info.disabledRepeatPlayback');
            break;
    }
}

function enablePlayMode(binding: VideoBinding, mode: PlayMode) {
    switch (mode) {
        case PlayMode.autoPause:
            binding.subtitleController.autoPauseContext.onStartedShowing = (subtitle) => {
                if (
                    binding.recordingMedia ||
                    binding.autoPausePreference !== AutoPausePreference.atStart ||
                    !isTrackSeekable(binding.seekableTracks, subtitle.track)
                ) {
                    return;
                }

                binding.pause();
            };
            binding.subtitleController.autoPauseContext.onWillStopShowing = (subtitle) => {
                if (!isTrackSeekable(binding.seekableTracks, subtitle.track)) {
                    return;
                }

                const shouldRepeat = binding._playModes.has(PlayMode.repeat);

                if (binding.autoPausePreference === AutoPausePreference.atEnd) {
                    if (!binding.recordingMedia) {
                        binding.pause();
                    }

                    binding._resetPendingAutoRepeatTargetTimestamp();
                    if (shouldRepeat) {
                        binding._pendingAutoRepeatTargetTimestamp = subtitle.start / 1000;
                    }
                } else if (shouldRepeat) {
                    binding.seek(subtitle.start / 1000);
                }
            };
            binding.subtitleController.notification('info.enabledAutoPause');
            break;
        case PlayMode.condensed:
            let seeking = false;
            binding.subtitleController.onNextSeekableToShow = async (subtitle) => {
                try {
                    if (
                        binding.recordingMedia ||
                        seeking ||
                        !isTrackSeekable(binding.seekableTracks, subtitle.track) ||
                        binding.video.paused ||
                        subtitle.start - binding.video.currentTime * 1000 <=
                            binding.condensedPlaybackMinimumSkipIntervalMs
                    ) {
                        return;
                    }

                    seeking = true;
                    binding.seek(subtitle.start / 1000);
                    await binding.play(true);
                    seeking = false;
                } finally {
                    seeking = false;
                }
            };
            binding.subtitleController.notification('info.enabledCondensedPlayback');
            break;
        case PlayMode.fastForward:
            binding.subtitleController.onSeekableSlice = async (slice: SubtitleSlice<IndexedSubtitleModel>) => {
                const subtitlesAreSufficientlyOffsetFromNow = (subtitleEdgeTime: number | undefined) => {
                    return (
                        subtitleEdgeTime &&
                        Math.abs(subtitleEdgeTime - binding.video.currentTime * 1000) >
                            binding.fastForwardPlaybackMinimumGapMs
                    );
                };
                if (
                    slice.showing.length === 0 &&
                    // Find latest ending subtitle among the shown last ones
                    subtitlesAreSufficientlyOffsetFromNow(
                        Math.max.apply(
                            undefined,
                            (slice?.lastShown || []).map((e) => e.end)
                        )
                    ) &&
                    // Find earliest starting subtitle among the next ones to be shown
                    subtitlesAreSufficientlyOffsetFromNow(
                        Math.min.apply(
                            undefined,
                            (slice?.nextToShow || []).map((e) => e.start)
                        )
                    )
                ) {
                    binding.video.playbackRate = binding.fastForwardModePlaybackRate;
                } else {
                    binding.video.playbackRate = 1;
                }
            };
            binding.subtitleController.notification('info.enabledFastForwardPlayback');
            break;
        case PlayMode.repeat:
            binding.subtitleController.autoPauseContext.onWillStopShowing = (subtitle) => {
                if (!isTrackSeekable(binding.seekableTracks, subtitle.track)) {
                    return;
                }

                const shouldAutoPause =
                    binding._playModes.has(PlayMode.autoPause) &&
                    binding.autoPausePreference === AutoPausePreference.atEnd &&
                    !binding.recordingMedia;

                binding._resetPendingAutoRepeatTargetTimestamp();

                if (shouldAutoPause) {
                    binding.pause();
                    binding._pendingAutoRepeatTargetTimestamp = subtitle.start / 1000;
                } else {
                    binding.seek(subtitle.start / 1000);
                }
            };

            binding.subtitleController.notification('info.enabledRepeatPlayback');
            break;
        case PlayMode.normal:
            binding.subtitleController.notification('info.disabledAllPlayModes');
            break;
        default:
            console.error('Unknown play mode ' + mode);
    }
}

export function seek(binding: VideoBinding, timestamp: number) {
    binding.cancelPendingPlay?.();
    if (netflix) {
        document.dispatchEvent(
            new CustomEvent('asbplayer-netflix-seek', {
                detail: timestamp * 1000,
            })
        );
    } else {
        seekWithNudge(binding.video, timestamp);
    }
}

export function replaySaviLine(binding: VideoBinding, startMs: number) {
    binding.saviTargetController?.skipPrewatchCard();
    return replayFrom(binding.video, startMs, (seconds) => binding.seek(seconds), netflix);
}

export async function play(binding: VideoBinding, internal = false): Promise<boolean> {
    binding.cancelPendingPlay?.();
    if (internal) binding.saviTargetController?.skipPrewatchCard();
    if (netflix) {
        await binding._playNetflix();
        return true;
    }

    const { video } = binding;
    return new Promise<boolean>((resolve) => {
        const controller = new AbortController();
        const { signal } = controller;
        const finish = (started: boolean) => {
            if (signal.aborted) return;
            controller.abort();
            clearTimeout(timeout);
            binding.cancelPendingPlay = undefined;
            resolve(started);
        };
        const cancel = () => finish(false);
        const timeout = setTimeout(cancel, 10000);
        binding.cancelPendingPlay = cancel;
        for (const event of ['emptied', 'error', 'ended']) {
            video.addEventListener(event, cancel, { signal });
        }
        // A pause queued by the previous clip may arrive after this play started.
        video.addEventListener(
            'pause',
            () => {
                if (video.paused) cancel();
            },
            { signal }
        );

        // A clip seeks just before calling play. Its own seeking event can arrive later.
        let requestedSeek = video.seeking ? video.currentTime : undefined;
        video.addEventListener('seeked', () => (requestedSeek = undefined), { signal });
        video.addEventListener(
            'seeking',
            () => {
                if (requestedSeek !== video.currentTime) cancel();
            },
            { signal }
        );

        // Some players interrupt play during buffering. Only the most recent
        // request may retry, and a missing readiness event must not hold a clip forever.
        const retry = async () => {
            video.removeEventListener('play', cancel);
            for (let i = 0; i < 3 && !signal.aborted; ++i) {
                try {
                    await video.play();
                    finish(true);
                    return;
                } catch {
                    // Keep the existing three attempts for transient player failures.
                }
            }
            cancel();
        };
        const interrupted = () => {
            if (signal.aborted || video.readyState === 4) return cancel();
            video.addEventListener('play', cancel, { signal });
            video.addEventListener('canplay', retry, { signal, once: true });
        };
        try {
            void video.play().then(() => finish(true), interrupted);
        } catch {
            interrupted();
        }
    });
}

export function playNetflix(binding: VideoBinding) {
    return new Promise((resolve, reject) => {
        const listener = async (evt: Event) => {
            binding.video.removeEventListener('play', listener);
            binding.video.removeEventListener('playing', listener);
            resolve(undefined);
        };

        binding.video.addEventListener('play', listener);
        binding.video.addEventListener('playing', listener);
        document.dispatchEvent(new CustomEvent('asbplayer-netflix-play'));
    });
}

export function pause(binding: VideoBinding) {
    binding.cancelPendingPlay?.();
    if (netflix) {
        document.dispatchEvent(new CustomEvent('asbplayer-netflix-pause'));
        return;
    }

    binding.video.pause();
}
