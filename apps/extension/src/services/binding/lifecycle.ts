import { ReadyFromVideoMessage, ReadyStateFromVideoMessage, VideoToExtensionCommand } from '@/lib';
import { adjacentSubtitle } from '@/lib/key-binder';
import { extractAnkiSettings } from '@/lib/settings';
import { OffsetAnchor } from '../element-overlay';
import { i18nInit } from '../i18n';
import type { VideoBinding } from './VideoBinding';
import { notifyVideoDisappeared } from './language';

export function bindVideo(binding: VideoBinding) {
    let bound = false;

    if (binding.video.readyState === 4) {
        binding._bind();
        bound = true;
    } else {
        binding.canPlayListener = (event) => {
            if (!bound) {
                binding._bind();
                bound = true;
            }

            const command: VideoToExtensionCommand<ReadyStateFromVideoMessage> = {
                sender: 'asbplayer-video',
                message: {
                    command: 'readyState',
                    value: 4,
                },
                src: binding._registeredVideoSrc,
            };

            browser.runtime.sendMessage(command);
        };
        binding.video.addEventListener('canplay', binding.canPlayListener);
    }
}

export function bindControllers(binding: VideoBinding) {
    binding._notifyReady();
    binding._subscribe();
    binding._refreshSettings().then(() => {
        binding.videoDataSyncController.requestSubtitles();
    });
    binding.subtitleController.bind();
    binding.saviHoverPause.start();
    binding.dragController.bind(binding);
    binding.mobileGestureController.bind();
    binding.bulkExportController.bind();
    binding.saviCaptureController.bind();
    binding.saviHoverDictionary.start();
    binding.syncImmersionGloss();
    void binding.saviEncounterReporter.start();
    binding.saviInteractionClock.bind();
    void binding.saviEngagementReporter.start();
    binding.saviControlsClearance.start();
    // The savi layer starts optimistically: the language verdict needs the
    // page's video data, which arrives later. applySaviLanguageGate() stops
    // it again if this turns out not to be the learning language.

    const seek = (forward: boolean) => {
        const subtitle = adjacentSubtitle(
            forward,
            binding.video.currentTime * 1000,
            binding.subtitleController.subtitles,
            binding.seekableTracks
        );

        if (subtitle !== null) {
            binding.seek(subtitle.start / 1000);
        }
    };

    binding.mobileGestureController.onSwipeLeft = () => seek(false);
    binding.mobileGestureController.onSwipeRight = () => seek(true);
}

export function notifyReady(binding: VideoBinding) {
    const command: VideoToExtensionCommand<ReadyFromVideoMessage> = {
        sender: 'asbplayer-video',
        message: {
            command: 'ready',
            duration: binding.video.duration,
            currentTime: binding.video.currentTime,
            paused: binding.video.paused,
            audioTracks: undefined,
            selectedAudioTrack: undefined,
            playbackRate: binding.video.playbackRate,
        },
        src: binding._registeredVideoSrc,
    };

    browser.runtime.sendMessage(command);
}

export async function refreshSettings(binding: VideoBinding) {
    const currentSettings = await binding.settings.getAll();
    binding.saviWatchInterest.setToolbarEnabled(currentSettings.saviStudyToolbar);
    binding._seekDuration = currentSettings.seekDuration;
    binding._speedChangeStep = currentSettings.speedChangeStep;
    binding.seekableTracks = currentSettings.seekableTracks;
    binding.recordMedia = currentSettings.streamingRecordMedia;
    binding.takeScreenshot = currentSettings.streamingTakeScreenshot;
    binding.cleanScreenshot = currentSettings.streamingTakeScreenshot && currentSettings.streamingCleanScreenshot;
    binding.condensedPlaybackMinimumSkipIntervalMs = currentSettings.streamingCondensedPlaybackMinimumSkipIntervalMs;
    binding.fastForwardModePlaybackRate = currentSettings.fastForwardModePlaybackRate;
    binding.imageDelay = currentSettings.streamingScreenshotDelay;
    binding.audioPaddingStart = currentSettings.audioPaddingStart;
    binding.audioPaddingEnd = currentSettings.audioPaddingEnd;
    binding.clickToMineDefaultAction = currentSettings.clickToMineDefaultAction;
    binding.maxImageWidth = currentSettings.maxImageWidth;
    binding.maxImageHeight = currentSettings.maxImageHeight;
    binding.copyToClipboardOnMine = currentSettings.copyToClipboardOnMine;
    binding.autoPausePreference = currentSettings.autoPausePreference;
    binding.alwaysPlayOnSubtitleRepeat = currentSettings.alwaysPlayOnSubtitleRepeat;
    binding.pauseOnHoverMode = currentSettings.pauseOnHoverMode;

    binding.subtitleController.displaySubtitles = currentSettings.streamingDisplaySubtitles;
    // The SETTING is the floor; controls-clearance rests the runtime offset
    // above the player's control bar. Apply ITS answer here, not the bare
    // setting: writing the setting dropped the text onto the control strip
    // on every settings reload, and it stayed there.
    binding.saviControlsClearance.baseOffsetPx = currentSettings.subtitlePositionOffset;
    binding.subtitleController.bottomSubtitlePositionOffset = binding.saviControlsClearance.effectiveOffsetPx();
    binding.subtitleController.topSubtitlePositionOffset = currentSettings.topSubtitlePositionOffset;
    binding.subtitleController.subtitlesWidth = currentSettings.subtitlesWidth;
    binding.subtitleController.surroundingSubtitlesCountRadius = currentSettings.surroundingSubtitlesCountRadius;
    binding.subtitleController.surroundingSubtitlesTimeRadius = currentSettings.surroundingSubtitlesTimeRadius;
    binding.subtitleController.autoCopyCurrentSubtitle = currentSettings.autoCopyCurrentSubtitle;
    binding.subtitleController.dictionaryTrackSettings = currentSettings.dictionaryTracks;
    binding.subtitleController.seekableTracks = currentSettings.seekableTracks;
    binding.subtitleController.autoCopyableTracks = currentSettings.autoCopyableTracks;

    const convertNetflixRubyChanged =
        binding.subtitleController.convertNetflixRuby !== currentSettings.convertNetflixRuby;
    binding.subtitleController.convertNetflixRuby = currentSettings.convertNetflixRuby;

    const subtitleHtmlChanged = binding.subtitleController.subtitleHtml !== currentSettings.subtitleHtml;
    binding.subtitleController.subtitleHtml = currentSettings.subtitleHtml;

    binding.subtitleController.saviHoldSubtitleMs = currentSettings.saviHoldSubtitleMs;
    binding.subtitleController.subtitleAnnotations.settingsUpdated(currentSettings);
    binding.subtitleController.setSubtitleSettings(currentSettings);
    // Re-arm with the current toggle + target language (both may change).
    //
    // SV-38: the gloss controllers belong here too. Each caches the target
    // language at `start()` from the local roaming cache, and that cache is
    // EMPTY while signed out — so a sign-in with this tab already open left
    // glossing armed against `''` until the page was reloaded. The reporters
    // were re-armed here and glossing was not, which is exactly why the
    // language setting appeared to "take effect" for some features and not
    // others.
    void binding.saviEncounterReporter.start();
    void binding.saviEngagementReporter.start();
    binding.syncImmersionGloss();

    if (convertNetflixRubyChanged || subtitleHtmlChanged) {
        binding.subtitleController.cacheHtml();
    }

    binding.subtitleController.refresh();

    binding.videoDataSyncController.updateSettings(currentSettings);
    binding.ankiUiController.updateSettings(
        {
            ...extractAnkiSettings(currentSettings),
            themeType: currentSettings.themeType,
            lastSelectedAnkiExportMode: currentSettings.lastSelectedAnkiExportMode,
        },
        binding.settings
    );
    binding.postMinePlayback = currentSettings.postMiningPlaybackState;
    binding.keyBindings.setKeyBindSet(binding, currentSettings.keyBindSet);

    if (currentSettings.streamingSubsDragAndDrop) {
        binding.dragController.bind(binding);
    } else {
        binding.dragController.unbind();
    }

    if (currentSettings.streamingEnableOverlay) {
        binding.mobileVideoOverlayController.offsetAnchor =
            currentSettings.subtitleAlignment === 'bottom' ? OffsetAnchor.top : OffsetAnchor.bottom;
        binding.mobileVideoOverlayController.bind();
        binding.mobileVideoOverlayController.updateModel();
    } else {
        binding.mobileVideoOverlayController.unbind();
    }

    await i18nInit(currentSettings.language);
}

export function unbind(binding: VideoBinding) {
    if (binding.canPlayListener) {
        binding.video.removeEventListener('canplay', binding.canPlayListener);
        binding.canPlayListener = undefined;
    }

    if (binding.playListener) {
        binding.video.removeEventListener('play', binding.playListener);
        binding.playListener = undefined;
    }

    if (binding.pauseListener) {
        binding.video.removeEventListener('pause', binding.pauseListener);
        binding.pauseListener = undefined;
    }

    if (binding.seekedListener) {
        binding.video.removeEventListener('seeked', binding.seekedListener);
        binding.seekedListener = undefined;
    }

    if (binding.playbackRateListener) {
        binding.video.removeEventListener('ratechange', binding.playbackRateListener);
        binding.playbackRateListener = undefined;
    }

    if (binding.videoChangeListener) {
        binding.video.removeEventListener('loadedmetadata', binding.videoChangeListener);
        binding.videoChangeListener = undefined;
    }

    if (binding.mouseMoveListener) {
        document.removeEventListener('mousemove', binding.mouseMoveListener);
        binding.mouseMoveListener = undefined;
    }

    if (binding.heartbeatInterval) {
        clearInterval(binding.heartbeatInterval);
        binding.heartbeatInterval = undefined;
    }

    if (binding.audioVolumeChangeListener) {
        binding.video.removeEventListener('volumechange', binding.audioVolumeChangeListener);
        binding.audioVolumeChangeListener = undefined;
    }

    binding.audioContext?.close();
    binding.audioContext = undefined;

    if (binding.listener) {
        browser.runtime.onMessage.removeListener(binding.listener);
        binding.listener = undefined;
    }

    binding.saviCaptureController.unbind();
    binding.saviWatchInterest.stop();
    binding.saviHoverPause.stop();
    binding.saviTargetController.stop();
    binding.saviHoverDictionary.stop();
    binding.saviGlossController.stop();
    binding.saviGlossHover.stop();
    binding.saviEncounterReporter.stop();
    binding.saviDaemonBanner.destroy();
    binding.saviEngagementReporter.stop();
    binding.saviInteractionClock.unbind();
    binding.saviControlsClearance.stop();
    binding.saviLanguageHush.destroy();
    binding._saviLanguageActive = true; // next video starts optimistic again
    binding.unsubscribeStatisticsSeek?.();
    binding.unsubscribeStatisticsSeek = undefined;
    binding.unsubscribeStatisticsSubtitleMine?.();
    binding.unsubscribeStatisticsSubtitleMine = undefined;

    binding.subtitleController.unbind();
    binding.dragController.unbind();
    binding.keyBindings.unbind();
    binding.videoDataSyncController.unbind();
    binding.mobileVideoOverlayController.unbind();
    binding.mobileGestureController.unbind();
    binding.notificationController.unbind();
    binding.ankiUiController.unbind();
    binding.ankiUiSavedState = undefined;
    binding.bulkExportController.unbind();
    binding.subscribed = false;

    notifyVideoDisappeared(binding, binding._registeredVideoSrc);
    binding._registeredVideoSrc = '';
    binding._lastSyncedLocation = undefined;
}
