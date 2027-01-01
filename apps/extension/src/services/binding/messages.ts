import {
    AckMessage,
    CardExportedMessage,
    CardSavedMessage,
    CardUpdatedMessage,
    CopySubtitleMessage,
    CurrentTimeToVideoMessage,
    NotificationDialogMessage,
    NotifyErrorMessage,
    OffsetToVideoMessage,
    PlaybackRateToVideoMessage,
    PostMineAction,
    PostMinePlayback,
    ScreenshotTakenMessage,
    ShowAnkiUiAfterRerecordMessage,
    ShowAnkiUiMessage,
    ShowCardSelectUiMessage,
    StartRecordingAudioViaCaptureStreamMessage,
    StartRecordingAudioWithTimeoutViaCaptureStreamMessage,
    StopRecordingAudioMessage,
    StopRecordingErrorCode,
    StopRecordingResponse,
    SubtitleModel,
    SubtitlesToVideoMessage,
    VideoToExtensionCommand,
    SaveTokenLocalMessage,
    DictionaryBuildAnkiCacheStateMessage,
    DictionaryBuildWaniKaniCacheStateMessage,
} from '@/lib';
import { sourceString } from '@/lib/util';
import { TimedRecordingInProgressError } from '../audio-recorder';
import type { VideoBinding } from './VideoBinding';
import { updatePosition } from './update-position';
import { openSaved } from './open-saved';
import { RecordingState, startAudioRecordingErrorResponse } from './recording';
import { notifyRequestingActiveTabPermission, captureStream, sendAudioBase64 } from './mining';

export function subscribeCommands(binding: VideoBinding) {
    binding.listener = (
        request: any,
        sender: Browser.runtime.MessageSender,
        sendResponse: (response?: any) => void
    ) => {
        if (
            request.sender === 'savi-extension-to-video' &&
            ['savi-update-position', 'savi-open-saved'].includes(request.message?.command)
        ) {
            if (sender.id !== browser.runtime.id || sender.tab || request.src !== binding._registeredVideoSrc) return;
            const { command, point, position, deadline } = request.message;
            const result =
                command === 'savi-open-saved'
                    ? openSaved(binding, point, deadline)
                    : updatePosition(binding, position, deadline);
            result.then(sendResponse).catch(() => sendResponse({ ok: false }));
            return true;
        }
        if (request.sender === 'savi-extension-to-video' && request.message?.command === 'savi-confirm-study') {
            const current = binding.saviWatchInterest.confirmStudy(request.message.actionId);
            if (current !== undefined) sendResponse(current);
            return;
        }
        if (request.sender === 'asbplayer-extension-to-video' && request.src === binding._registeredVideoSrc) {
            switch (request.message.command) {
                case 'init':
                    binding._notifyReady();
                    break;
                case 'ready':
                    // ignore
                    break;
                case 'play':
                    binding.play();
                    break;
                case 'pause':
                    binding.pause();
                    break;
                case 'currentTime':
                    const currentTimeMessage = request.message as CurrentTimeToVideoMessage;
                    binding.seek(currentTimeMessage.value);
                    break;
                case 'close':
                    // ignore
                    break;
                case 'subtitles': {
                    const subtitlesMessage = request.message as SubtitlesToVideoMessage;
                    const subtitles: SubtitleModel[] = subtitlesMessage.value;
                    binding._updateSubtitles(
                        subtitles.map((s, index) => ({ ...s, index })),
                        subtitlesMessage.names || [subtitlesMessage.name]
                    );
                    break;
                }
                case 'request-subtitles': {
                    sendResponse({
                        subtitles: binding.subtitleController.subtitles,
                        subtitleFileNames: binding.subtitleController.subtitleFileNames ?? [],
                    });
                    break;
                }
                // This is useful because when we kick off bulk export the side panel needs to know
                // what subtitle to start from.
                case 'request-current-subtitle':
                    const [currentSubtitle] = binding.subtitleController.currentSubtitle();
                    sendResponse({
                        currentSubtitle: currentSubtitle,
                        currentSubtitleIndex: currentSubtitle?.index ?? null,
                    });
                    break;
                case 'start-bulk-export':
                    binding.bulkExportController.start();
                    break;
                case 'cancel-bulk-export':
                    binding.bulkExportController.cancel();
                    break;
                case 'offset':
                    const offsetMessage = request.message as OffsetToVideoMessage;
                    binding.subtitleController.offset(offsetMessage.value, !offsetMessage.echo);
                    break;
                case 'playbackRate':
                    const playbackRateMessage = request.message as PlaybackRateToVideoMessage;
                    binding.video.playbackRate = playbackRateMessage.value;
                    break;
                case 'subtitleSettings':
                    // ignore
                    break;
                case 'ankiSettings':
                    // ignore
                    break;
                case 'miscSettings':
                    // ignore
                    break;
                case 'settings-updated':
                    binding._refreshSettings();
                    break;
                case 'copy-subtitle':
                    const copySubtitleMessage = request.message as CopySubtitleMessage;

                    if (binding._synced) {
                        if (
                            copySubtitleMessage.subtitle !== undefined &&
                            copySubtitleMessage.surroundingSubtitles !== undefined
                        ) {
                            binding._copySubtitle(copySubtitleMessage);
                        } else if (binding.subtitleController.subtitles.length > 0) {
                            const [subtitle, surroundingSubtitles] = binding.subtitleController.currentSubtitle();
                            if (subtitle !== null && surroundingSubtitles !== null) {
                                binding._copySubtitle({ ...copySubtitleMessage, subtitle, surroundingSubtitles });
                            }
                        } else {
                            binding._toggleRecordingMedia(copySubtitleMessage.postMineAction);
                        }

                        binding.mobileVideoOverlayController.updateModel();
                    }
                    break;
                case 'toggle-recording':
                    if (binding._synced) {
                        binding._toggleRecordingMedia(PostMineAction.showAnkiDialog);
                        binding.mobileVideoOverlayController.updateModel();
                    }
                    break;
                case 'card-updated':
                case 'card-exported':
                case 'card-saved':
                    const cardMessage = request.message as CardUpdatedMessage | CardExportedMessage | CardSavedMessage;
                    let locKey: string;
                    switch (cardMessage.command) {
                        case 'card-updated':
                            locKey = 'info.updatedCard';
                            binding.subtitleController.subtitleAnnotations.ankiCardWasModified();
                            break;
                        case 'card-exported':
                            locKey = 'info.exportedCard';
                            binding.subtitleController.subtitleAnnotations.ankiCardWasModified();
                            break;
                        case 'card-saved':
                            locKey = 'info.copiedSubtitle2';
                            break;
                    }
                    binding.subtitleController.notification(locKey, { result: request.message.cardName });
                    binding.ankiUiSavedState = {
                        ...cardMessage,
                        text: cardMessage.text ?? '',
                        definition: cardMessage.definition ?? '',
                        word: cardMessage.word ?? cardMessage.cardName,
                        source: sourceString(binding.subtitleFileName(), cardMessage.subtitle.start),
                        url: cardMessage.url ?? '',
                        customFieldValues: cardMessage.customFieldValues ?? {},
                        timestampInterval: [cardMessage.subtitle.start, cardMessage.subtitle.end],
                        initialTimestampInterval: [cardMessage.subtitle.start, cardMessage.subtitle.end],
                        lastAppliedTimestampIntervalToText: [cardMessage.subtitle.start, cardMessage.subtitle.end],
                        lastAppliedTimestampIntervalToAudio: [cardMessage.subtitle.start, cardMessage.subtitle.end],
                        dialogRequestedTimestamp: binding.video.currentTime * 1000,
                    };
                    binding.mobileVideoOverlayController.updateModel();
                    break;
                case 'card-updated-dialog':
                case 'card-exported-dialog':
                    binding.subtitleController.subtitleAnnotations.ankiCardWasModified();
                    break;
                case 'save-token-local':
                    const { track, token, status, states, applyStates } = request.message as SaveTokenLocalMessage;
                    binding.subtitleController.subtitleAnnotations.saveTokenLocal(
                        track,
                        token,
                        status,
                        states,
                        applyStates
                    );
                    break;
                case 'dictionary-build-anki-cache-state':
                    const state = request.message as DictionaryBuildAnkiCacheStateMessage;
                    binding.subtitleController.subtitleAnnotations.buildAnkiCacheStateChange(state);
                    break;
                case 'dictionary-build-wanikani-cache-state': {
                    const state = request.message as DictionaryBuildWaniKaniCacheStateMessage;
                    binding.subtitleController.subtitleAnnotations.buildWaniKaniCacheStateChange(state);
                    break;
                }
                case 'notify-error':
                    const notifyErrorMessage = request.message as NotifyErrorMessage;
                    binding.subtitleController.notification('info.error', { message: notifyErrorMessage.message });
                    break;
                case 'recording-started':
                    binding.recordingState = RecordingState.started;
                    break;
                case 'recording-finished':
                    binding.recordingState = RecordingState.notRecording;
                    binding.recordingMediaStartedTimestamp = undefined;

                    switch (binding.postMinePlayback) {
                        case PostMinePlayback.remember:
                            if (!binding.wasPlayingBeforeRecordingMedia) {
                                binding.video.pause();
                            } else if (!binding.video.paused) {
                                binding.mobileVideoOverlayController.hide();
                            }
                            break;
                        case PostMinePlayback.play:
                            // already playing, don't need to do anything
                            binding.mobileVideoOverlayController.hide();
                            break;
                        case PostMinePlayback.pause:
                            binding.video.pause();
                            break;
                    }
                    break;
                case 'show-anki-ui':
                    const showAnkiUiMessage = request.message as ShowAnkiUiMessage;
                    binding.ankiUiController.show(binding, showAnkiUiMessage);
                    break;
                case 'show-card-select-ui':
                    const showCardSelectUiMessage = request.message as ShowCardSelectUiMessage;
                    binding.ankiUiController.showCardSelect(binding, showCardSelectUiMessage);
                    break;
                case 'show-anki-ui-after-rerecord':
                    const showAnkiUiAfterRerecordMessage = request.message as ShowAnkiUiAfterRerecordMessage;
                    binding.ankiUiController.showAfterRerecord(binding, showAnkiUiAfterRerecordMessage.uiState);
                    break;
                case 'take-screenshot':
                    if (binding._synced) {
                        if (binding.ankiUiController.showing) {
                            binding.ankiUiController.requestRewind(binding);
                        } else {
                            binding._takeScreenshot();
                        }
                    }
                    break;
                case 'screenshot-taken':
                    const screenshotTakenMessage = request.message as ScreenshotTakenMessage;
                    binding.subtitleController.forceHideSubtitles = false;
                    binding.mobileVideoOverlayController.forceHide = false;
                    binding.controlsController.show();

                    if (!binding.recordingMedia && screenshotTakenMessage.ankiUiState) {
                        binding.ankiUiController.showAfterRetakingScreenshot(
                            binding,
                            screenshotTakenMessage.ankiUiState
                        );
                    }
                    break;
                case 'alert':
                    // ignore
                    break;
                case 'request-active-tab-permission':
                    binding.notificationController.onClose = () => {
                        notifyRequestingActiveTabPermission(binding, false);
                    };
                    binding.notificationController.show(
                        'activeTabPermissionRequest.title',
                        'activeTabPermissionRequest.prompt'
                    );
                    notifyRequestingActiveTabPermission(binding, true);
                    break;
                case 'granted-active-tab-permission':
                    if (binding.notificationController.showing) {
                        binding.notificationController.show(
                            'activeTabPermissionRequest.grantedTitle',
                            'activeTabPermissionRequest.grantedPrompt'
                        );
                    }
                    break;
                case 'load-subtitles':
                    binding.showVideoDataDialog(false);
                    break;
                case 'start-recording-audio-with-timeout':
                    const startRecordingAudioWithTimeoutMessage =
                        request.message as StartRecordingAudioWithTimeoutViaCaptureStreamMessage;

                    captureStream(binding)
                        .then((stream) =>
                            binding._audioRecorder
                                .stopSafely(true)
                                .then(() =>
                                    binding._audioRecorder.startWithTimeout(
                                        stream,
                                        startRecordingAudioWithTimeoutMessage.timeout,
                                        () => sendResponse({ started: true }),
                                        true
                                    )
                                )
                        )
                        .then((audioBase64) =>
                            sendAudioBase64(
                                binding,
                                audioBase64,
                                startRecordingAudioWithTimeoutMessage.requestId,
                                startRecordingAudioWithTimeoutMessage.encodeAsMp3
                            )
                        )
                        .catch((e) => {
                            sendResponse(startAudioRecordingErrorResponse(e));
                        });
                    return true;
                case 'start-recording-audio':
                    binding.currentAudioRecordingRequestId = (
                        request.message as StartRecordingAudioViaCaptureStreamMessage
                    ).requestId;
                    captureStream(binding)
                        .then((stream) =>
                            binding._audioRecorder
                                .stopSafely(true)
                                .then(() => binding._audioRecorder.start(stream, true))
                        )
                        .then(() => sendResponse({ started: true }))
                        .catch((e) => {
                            sendResponse(startAudioRecordingErrorResponse(e));
                        });
                    return true;
                case 'stop-recording-audio':
                    const stopRecordingAudioMessage = request.message as StopRecordingAudioMessage;
                    binding._audioRecorder
                        .stop(true)
                        .then((audioBase64) => {
                            sendResponse({ stopped: true });
                            sendAudioBase64(
                                binding,
                                audioBase64,
                                binding.currentAudioRecordingRequestId!,
                                stopRecordingAudioMessage.encodeAsMp3
                            );
                        })
                        .catch((e) => {
                            let errorCode: StopRecordingErrorCode;

                            if (e instanceof TimedRecordingInProgressError) {
                                errorCode = StopRecordingErrorCode.timedAudioRecordingInProgress;
                            } else {
                                console.error(e);
                                errorCode = StopRecordingErrorCode.other;
                            }

                            const errorResponse: StopRecordingResponse = {
                                stopped: false,
                                error: {
                                    code: errorCode,
                                    message: e.message,
                                },
                            };
                            sendResponse(errorResponse);
                        });
                    return true;
                case 'notification-dialog':
                    const notificationDialogMessage = request.message as NotificationDialogMessage;
                    binding.notificationController.show(
                        notificationDialogMessage.titleLocKey,
                        notificationDialogMessage.messageLocKey
                    );
                    break;
            }

            if ('messageId' in request.message) {
                const ackCommand: VideoToExtensionCommand<AckMessage> = {
                    sender: 'asbplayer-video',
                    message: {
                        command: 'ack-message',
                        messageId: request.message['messageId'],
                    },
                    src: binding._registeredVideoSrc,
                };
                browser.runtime.sendMessage(ackCommand);
            }
        }
    };

    browser.runtime.onMessage.addListener(binding.listener);
    binding.unsubscribeStatisticsSeek = binding.dictionary.onRequestStatisticsSeek((timestamp, mediaId) => {
        // The worker routes by tab. Every element in the receiving frame hears the request.
        if (binding._registeredVideoSrc !== mediaId || !binding.uniqueVideoSource(mediaId)) return;
        binding.seek(timestamp / 1000);
    });
    binding.unsubscribeStatisticsSubtitleMine = binding.dictionary.onRequestStatisticsMineSentences(
        (_mediaId, indexes) => {
            const index = indexes[0];
            if (index === undefined) return;
            const [resolvedSubtitle, resolvedSurroundingSubtitles] = binding.subtitleController.subtitleAtIndex(index);
            if (resolvedSubtitle === null || resolvedSurroundingSubtitles === null) return;
            void binding._copySubtitle({
                command: 'copy-subtitle',
                postMineAction: binding.clickToMineDefaultAction,
                subtitle: resolvedSubtitle,
                surroundingSubtitles: resolvedSurroundingSubtitles,
            });
        }
    );
    binding.subscribed = true;
}
