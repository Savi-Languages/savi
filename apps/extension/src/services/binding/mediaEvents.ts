import {
    CurrentTimeFromVideoMessage,
    PauseFromVideoMessage,
    PlaybackRateFromVideoMessage,
    PlayFromVideoMessage,
    PlayMode,
    ReadyStateFromVideoMessage,
    VideoHeartbeatMessage,
    VideoToExtensionCommand,
} from '@/lib';
import { PauseOnHoverMode } from '@/lib/settings';
import { buildSubtitleTracks } from '@/lib/util';
import { shouldPauseForAsbplayerHover, isSubtitleHoverTarget } from '../pause-on-hover';
import type { VideoBinding } from './VideoBinding';

export function subscribeMedia(binding: VideoBinding) {
    binding.playListener = (event) => {
        const command: VideoToExtensionCommand<PlayFromVideoMessage> = {
            sender: 'asbplayer-video',
            message: {
                command: 'play',
                echo: false,
            },
            src: binding._registeredVideoSrc,
        };

        browser.runtime.sendMessage(command);
        binding.pausedDueToHover = false;

        if (binding._playModes.has(PlayMode.repeat) && binding._pendingAutoRepeatTargetTimestamp !== undefined) {
            binding.seek(binding._pendingAutoRepeatTargetTimestamp);
            binding._resetPendingAutoRepeatTargetTimestamp();
        }
    };

    binding.pauseListener = (event) => {
        const command: VideoToExtensionCommand<PauseFromVideoMessage> = {
            sender: 'asbplayer-video',
            message: {
                command: 'pause',
                echo: false,
            },
            src: binding._registeredVideoSrc,
        };

        browser.runtime.sendMessage(command);

        if (binding.recordingMedia && binding.recordingPostMineAction !== undefined) {
            binding._toggleRecordingMedia(binding.recordingPostMineAction);
        }
    };

    binding.seekedListener = (event) => {
        binding._resetPendingAutoRepeatTargetTimestamp();

        const currentTimeCommand: VideoToExtensionCommand<CurrentTimeFromVideoMessage> = {
            sender: 'asbplayer-video',
            message: {
                command: 'currentTime',
                value: binding.video.currentTime,
                echo: false,
            },
            src: binding._registeredVideoSrc,
        };
        const readyStateCommand: VideoToExtensionCommand<ReadyStateFromVideoMessage> = {
            sender: 'asbplayer-video',
            message: {
                command: 'readyState',
                value: binding.video.readyState,
            },
            src: binding._registeredVideoSrc,
        };

        browser.runtime.sendMessage(currentTimeCommand);
        browser.runtime.sendMessage(readyStateCommand);

        binding.subtitleController.autoPauseContext.seekTo(binding.video.currentTime * 1000);
    };

    binding.playbackRateListener = (event) => {
        const command: VideoToExtensionCommand<PlaybackRateFromVideoMessage> = {
            sender: 'asbplayer-video',
            message: {
                command: 'playbackRate',
                value: binding.video.playbackRate,
                echo: false,
            },
            src: binding._registeredVideoSrc,
        };

        browser.runtime.sendMessage(command);

        if (binding._synced && !binding._playModes.has(PlayMode.fastForward)) {
            binding.subtitleController.notification('info.playbackRate', {
                rate: binding.video.playbackRate.toFixed(1),
            });
        }
        binding.mobileVideoOverlayController.updateModel();
    };

    binding.video.addEventListener('play', binding.playListener);
    binding.video.addEventListener('pause', binding.pauseListener);
    binding.video.addEventListener('seeked', binding.seekedListener);
    binding.video.addEventListener('ratechange', binding.playbackRateListener);

    binding.subtitleController.onMouseOver = (mouseEvent: MouseEvent) => {
        // Only pause when actually over subtitle TEXT — not the wide empty
        // space of the subtitle container (hovering the blank area beside
        // the text should not pause).
        const overText = isSubtitleHoverTarget(mouseEvent.target);
        // When Savi handles the hover, let playback reach the subtitle boundary
        // before holding. asbplayer's immediate hover-pause remains the fallback.
        if (
            shouldPauseForAsbplayerHover({
                overSubtitleText: overText,
                pauseOnHoverEnabled: binding.pauseOnHoverMode !== PauseOnHoverMode.disabled,
                videoPaused: binding.video.paused,
                saviHoverPauseActive: binding.saviHoverPause.handlesHover(mouseEvent.target),
            })
        ) {
            binding.pause();
            binding.pausedDueToHover = true;

            if (binding.mouseMoveListener) {
                document.removeEventListener('mousemove', binding.mouseMoveListener);
                binding.mouseMoveListener = undefined;
            }

            binding.mouseMoveListener = (e: MouseEvent) => {
                // Stay paused while the cursor is on subtitle text OR savi's
                // own hover surfaces (the dictionary popup / the word→popup
                // bridge) — so moving onto the popup to click "+ Add to Anki"
                // keeps it paused. Resume only once off both.
                const onText = isSubtitleHoverTarget(e.target);
                const onHoverSurface = binding.saviHoverDictionary.isOverHoverSurface(e.clientX, e.clientY);
                if (binding._shouldAutoResumeOnSubtitlesMouseOut && !onText && !onHoverSurface) {
                    binding.play(true);
                    binding.pausedDueToHover = false;
                }
            };

            document.addEventListener('mousemove', binding.mouseMoveListener);
        }
        binding.hoveredToken.handleMouseOver(mouseEvent);
    };
    binding.subtitleController.onMouseOut = (mouseEvent: MouseEvent) => binding.hoveredToken.handleMouseOut(mouseEvent);

    if (binding.hasPageScript) {
        binding.videoChangeListener = () => {
            binding._updateRegisteredVideoSrc(binding.video.src || binding._fallbackVideoSrc);

            // Player events (e.g. Hulu blob URL rotation) can fire loadedmetadata
            // without an actual video change. Skip refresh when the picker is open
            // here or subtitles are already synced for it.
            if (
                binding.videoDataSyncController.pickerVisible &&
                binding.videoDataSyncController.openedLocation === window.location.href
            ) {
                return;
            }

            if (binding._synced && binding._lastSyncedLocation === window.location.href) {
                return;
            }

            binding.videoDataSyncController.requestSubtitles();
            binding._resetSubtitles();
        };
        binding.video.addEventListener('loadedmetadata', binding.videoChangeListener);
    }

    binding.heartbeatInterval = setInterval(() => {
        binding._updateRegisteredVideoSrc(binding.video.src || binding._fallbackVideoSrc);

        // One line, no new listeners: 1 s sampling against the clock's
        // 5 s max-delta is exactly the right granularity.
        binding.saviEngagementReporter.tick({
            playing: !binding.video.paused && !binding.video.ended && binding.video.readyState >= 2,
            visible: document.visibilityState === 'visible',
            focused: document.hasFocus(),
            // `played` is native and resets with the media resource, so a
            // new episode in the same SPA starts un-played with no state
            // of our own to keep in sync.
            everPlayed: binding.video.played.length > 0,
            ended: binding.video.ended,
        });

        const command: VideoToExtensionCommand<VideoHeartbeatMessage> = {
            sender: 'asbplayer-video',
            message: {
                command: 'heartbeat',
                subscribed: binding.subscribed,
                synced: binding._synced,
                syncedTimestamp: binding._syncedTimestamp,
                loadedSubtitles: binding.subtitleController.subtitles.length > 0,
                subtitleTracks: buildSubtitleTracks(
                    binding.subtitleController.subtitles,
                    binding.subtitleController.subtitleFileNames ?? []
                ),
            },
            src: binding._registeredVideoSrc,
        };

        browser.runtime.sendMessage(command);
    }, 1000);

    window.addEventListener('beforeunload', (event) => {
        binding.heartbeatInterval && clearInterval(binding.heartbeatInterval);
    });

    // Best-effort only — sendMessage during teardown is unreliable. The
    // clock's 5-minute chunking is the real safety net; this just
    // shortens the tail when a tab closes mid-block.
    window.addEventListener('pagehide', () => binding.saviEngagementReporter.flush());
}
