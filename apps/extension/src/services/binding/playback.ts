import { AutoPausePreference, PlayMode, IndexedSubtitleModel, SubtitleModel } from '@/lib';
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
                    repeatSubtitle(binding, subtitle);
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
            binding._resetPendingAutoRepeatTargetTimestamp();
            binding.subtitleController.autoPauseContext.clear();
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
                        binding._pendingAutoRepeatTargetTimestamp =
                            binding.subtitleController.autoPauseContext.repeatStart(subtitle) / 1000;
                    }
                } else if (shouldRepeat) {
                    repeatSubtitle(binding, subtitle);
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
                    binding._pendingAutoRepeatTargetTimestamp =
                        binding.subtitleController.autoPauseContext.repeatStart(subtitle) / 1000;
                } else {
                    repeatSubtitle(binding, subtitle);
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

function repeatSubtitle(binding: VideoBinding, subtitle: SubtitleModel) {
    const ended = binding.video.ended;
    binding.seek(binding.subtitleController.autoPauseContext.repeatStart(subtitle) / 1000);
    if (ended) void binding.play(true);
}

export function seek(binding: VideoBinding, timestamp: number) {
    binding.subtitleController.autoPauseContext.seekTo(timestamp * 1000);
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

export async function play(binding: VideoBinding, internal = false) {
    if (internal) binding.saviTargetController?.skipPrewatchCard();
    if (netflix) {
        await binding._playNetflix();
        return;
    }

    try {
        await binding.video.play();
    } catch (ex) {
        // Ignore exception

        if (binding.video.readyState !== 4) {
            // Deal with Amazon Prime player pausing in the middle of play, without loss of generality
            return new Promise((resolve, reject) => {
                const listener = async (evt: Event) => {
                    let retries = 3;

                    for (let i = 0; i < retries; ++i) {
                        try {
                            await binding.video.play();
                            break;
                        } catch (ex2) {
                            console.error(ex2);
                        }
                    }

                    resolve(undefined);
                    binding.video.removeEventListener('canplay', listener);
                };

                binding.video.addEventListener('canplay', listener);
            });
        }
    }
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
    if (netflix) {
        document.dispatchEvent(new CustomEvent('asbplayer-netflix-pause'));
        return;
    }

    binding.video.pause();
}
