import {
    AnkiUiSavedState,
    AudioBase64Message,
    CopySubtitleMessage,
    EncodeMp3InServiceWorkerMessage,
    PostMineAction,
    RecordMediaAndForwardSubtitleMessage,
    RequestingActiveTabPermsisionMessage,
    RerecordMediaMessage,
    StartRecordingMediaMessage,
    StopRecordingMediaMessage,
    TakeScreenshotFromExtensionMessage,
    VideoToExtensionCommand,
} from '@/lib';
import { extractText, subtitleTimestampWithDelay, surroundingSubtitlesAroundInterval } from '@/lib/util';
import type { VideoBinding } from './VideoBinding';
import { RecordingState } from './recording';

function restoreControls(binding: VideoBinding) {
    binding.subtitleController.forceHideSubtitles = false;
    binding.mobileVideoOverlayController.forceHide = false;
    binding.controlsController.show();
}

async function startRecordingPlayback(binding: VideoBinding) {
    if (await binding.play(true)) return true;
    if (binding.recordingState === RecordingState.requested) {
        binding.recordingState = RecordingState.notRecording;
        binding.recordingMediaStartedTimestamp = undefined;
        binding.recordingPostMineAction = undefined;
        binding.wasPlayingBeforeRecordingMedia = undefined;
        if (binding.recordingMediaWithScreenshot && binding.cleanScreenshot) restoreControls(binding);
        binding.recordingMediaWithScreenshot = false;
    }
    return false;
}

export async function takeScreenshot(binding: VideoBinding) {
    if (!binding.takeScreenshot) {
        return;
    }

    const saved = binding.ankiUiSavedState;
    const media = binding._registeredVideoSrc;
    await binding._prepareScreenshot();
    const allowed = !saved || (await binding.ankiUiController.canRetake(binding, saved));
    if (!allowed || binding.ankiUiSavedState !== saved || media !== binding._registeredVideoSrc) {
        if (binding.ankiUiSavedState === saved) binding.ankiUiSavedState = undefined;
        if (binding.cleanScreenshot) restoreControls(binding);
        binding.subtitleController.notification('info.error', {
            message: 'Account or video changed. Open the clip again.',
        });
        return;
    }

    const command: VideoToExtensionCommand<TakeScreenshotFromExtensionMessage> = {
        sender: 'asbplayer-video',
        message: {
            command: 'take-screenshot',
            ankiUiState: saved,
            ...binding._imageCaptureParams,
            subtitleFileName: binding.subtitleFileName(),
            mediaTimestamp: binding.video.currentTime * 1000,
        },
        src: binding._registeredVideoSrc,
    };

    browser.runtime.sendMessage(command);
    if (binding.ankiUiSavedState === saved) binding.ankiUiSavedState = undefined;
}

export async function copySubtitle(
    binding: VideoBinding,
    {
        postMineAction,
        subtitle,
        surroundingSubtitles,
        text,
        definition,
        word,
        customFieldValues,
        isBulkExport,
    }: CopySubtitleMessage
) {
    if (!subtitle || !surroundingSubtitles) {
        return false;
    }

    if (binding.recordMedia && binding.recordingMedia) {
        return false;
    }

    if (binding.copyToClipboardOnMine) {
        navigator.clipboard.writeText(subtitle.text);
    }

    const mediaTimestamp = subtitleTimestampWithDelay(subtitle, binding.imageDelay);

    if (binding.takeScreenshot) {
        await binding._prepareScreenshot();
    }

    if (binding.recordMedia && binding.recordingMedia) {
        // In case recording state changed during the await above
        return false;
    }

    if (binding.recordMedia) {
        binding.recordingState = RecordingState.requested;
        binding.recordingPostMineAction = postMineAction;
        binding.wasPlayingBeforeRecordingMedia = !binding.video.paused;
        binding.recordingMediaStartedTimestamp = binding.video.currentTime * 1000;
        binding.recordingMediaWithScreenshot = binding.takeScreenshot;
        const start = Math.max(0, subtitle.start - binding.audioPaddingStart);
        binding.seek(start / 1000);
        if (!(await startRecordingPlayback(binding))) return false;
    }

    if (!text || subtitle.text.includes(text.trim())) {
        text = extractText(subtitle, surroundingSubtitles);
    }

    const imageDelay = Math.max(0, mediaTimestamp - binding.video.currentTime * 1000);

    const command: VideoToExtensionCommand<RecordMediaAndForwardSubtitleMessage> = {
        sender: 'asbplayer-video',
        message: {
            command: 'record-media-and-forward-subtitle',
            subtitle: subtitle,
            surroundingSubtitles: surroundingSubtitles,
            record: binding.recordMedia,
            screenshot: binding.takeScreenshot,
            url: binding.url(subtitle.start, subtitle.end),
            mediaTimestamp,
            subtitleFileName: binding.subtitleFileName(subtitle.track),
            postMineAction: postMineAction,
            audioPaddingStart: binding.audioPaddingStart,
            audioPaddingEnd: binding.audioPaddingEnd,
            imageDelay,
            playbackRate: binding.video.playbackRate,
            text,
            definition,
            word,
            customFieldValues,
            isBulkExport,
            ...binding._imageCaptureParams,
        },
        src: binding._registeredVideoSrc,
    };

    browser.runtime.sendMessage(command);
    return true;
}

export async function copySubtitleForBulk(binding: VideoBinding, message: CopySubtitleMessage) {
    return binding._copySubtitle(message);
}

export async function toggleRecordingMedia(binding: VideoBinding, postMineAction: PostMineAction) {
    if (binding.recordingState === RecordingState.requested) {
        return;
    }

    if (binding.recordingState === RecordingState.started) {
        const currentTimestamp = binding.video.currentTime * 1000;
        const command: VideoToExtensionCommand<StopRecordingMediaMessage> = {
            sender: 'asbplayer-video',
            message: {
                command: 'stop-recording-media',
                postMineAction: postMineAction,
                startTimestamp: binding.recordingMediaStartedTimestamp!,
                endTimestamp: currentTimestamp,
                playbackRate: binding.video.playbackRate,
                screenshot: binding.recordingMediaWithScreenshot,
                videoDuration: binding.video.duration * 1000,
                url: binding.url(binding.recordingMediaStartedTimestamp!, currentTimestamp),
                subtitleFileName: binding.subtitleFileName(),
                ...binding._imageCaptureParams,
                ...recordingContext(binding, binding.recordingMediaStartedTimestamp!, currentTimestamp),
            },
            src: binding._registeredVideoSrc,
        };

        browser.runtime.sendMessage(command);
    } else {
        binding.ankiUiSavedState = undefined;

        if (binding.takeScreenshot) {
            await binding._prepareScreenshot();
        }

        const timestamp = binding.video.currentTime * 1000;

        if (binding.recordMedia) {
            binding.recordingState = RecordingState.requested;
            binding.wasPlayingBeforeRecordingMedia = !binding.video.paused;
            binding.recordingMediaStartedTimestamp = timestamp;
            binding.recordingMediaWithScreenshot = binding.takeScreenshot;
            binding.recordingPostMineAction = postMineAction;

            if (binding.video.paused && !(await startRecordingPlayback(binding))) return;
        }

        const command: VideoToExtensionCommand<StartRecordingMediaMessage> = {
            sender: 'asbplayer-video',
            message: {
                command: 'start-recording-media',
                mediaTimestamp: timestamp,
                record: binding.recordMedia,
                postMineAction: postMineAction,
                screenshot: binding.takeScreenshot,
                url: binding.url(timestamp),
                subtitleFileName: binding.subtitleFileName(),
                imageDelay: binding.imageDelay,
                ...binding._imageCaptureParams,
            },
            src: binding._registeredVideoSrc,
        };

        browser.runtime.sendMessage(command);
    }
}

function recordingContext(binding: VideoBinding, start: number, end: number) {
    return surroundingSubtitlesAroundInterval(
        binding.subtitleController.subtitles,
        start,
        end,
        binding.ankiUiController.settings!.surroundingSubtitlesCountRadius,
        binding.ankiUiController.settings!.surroundingSubtitlesTimeRadius
    );
}

export async function prepareScreenshot(binding: VideoBinding) {
    if (binding.cleanScreenshot) {
        binding.notificationController.hide();
        binding.subtitleController.forceHideSubtitles = true;
        binding.mobileVideoOverlayController.forceHide = true;
        await binding.controlsController.hide();
    }
}

export async function rerecord(binding: VideoBinding, start: number, end: number, uiState: AnkiUiSavedState) {
    if (binding.recordingMedia) {
        return false;
    }

    const noSubtitles = binding.subtitleController.subtitles.length === 0;
    const audioPaddingStart = noSubtitles ? 0 : binding.audioPaddingStart;
    const audioPaddingEnd = noSubtitles ? 0 : binding.audioPaddingEnd;
    binding.recordingState = RecordingState.requested;
    binding.recordingMediaStartedTimestamp = binding.video.currentTime * 1000;
    binding.recordingMediaWithScreenshot = false;
    binding.seek(Math.max(0, start - audioPaddingStart) / 1000);
    if (!(await startRecordingPlayback(binding))) return false;

    const command: VideoToExtensionCommand<RerecordMediaMessage> = {
        sender: 'asbplayer-video',
        message: {
            command: 'rerecord-media',
            duration: end - start,
            uiState: uiState,
            audioPaddingStart: audioPaddingStart,
            audioPaddingEnd: audioPaddingEnd,
            playbackRate: binding.video.playbackRate,
            timestamp: start,
            subtitleFileName: binding.subtitleFileName(),
        },
        src: binding._registeredVideoSrc,
    };

    browser.runtime.sendMessage(command);
    return true;
}

export function captureStream(binding: VideoBinding): Promise<MediaStream> {
    return new Promise((resolve, reject) => {
        const existingStream = existingActiveAudioStream(binding);

        if (existingStream !== undefined) {
            resolve(existingStream);
            return;
        }

        try {
            let stream: MediaStream | undefined;

            let usedMozCapture = false;

            if (typeof (binding.video as any).captureStream === 'function') {
                // Introduced in Firefox 149
                stream = (binding.video as any).captureStream();
            } else if (typeof (binding.video as any).mozCaptureStreamUntilEnded === 'function') {
                stream = (binding.video as any).mozCaptureStreamUntilEnded();
                usedMozCapture = true;
            }

            if (stream === undefined) {
                reject(new Error('Unable to capture stream from audio'));
                return;
            }

            const audioStream = new MediaStream();

            for (const track of stream.getVideoTracks()) {
                track.stop();
            }

            for (const track of stream.getAudioTracks()) {
                if (track.enabled) {
                    audioStream.addTrack(track);
                }
            }

            let recordingStream = audioStream;

            if (usedMozCapture) {
                // mozCaptureStreamUntilEnded diverts audio away from speakers,
                // so route it back via AudioContext to keep audio audible
                const audioContext = new AudioContext();
                const source = audioContext.createMediaStreamSource(audioStream);
                source.connect(audioContext.destination);
                binding.audioContext = audioContext;
            } else {
                // captureStream() captures at raw volume, independent of video.volume.
                // Apply video.volume via a GainNode so the recording level matches what the user hears.
                const audioContext = new AudioContext();
                const source = audioContext.createMediaStreamSource(audioStream);
                const gainNode = audioContext.createGain();
                gainNode.gain.value = binding.video.muted ? 0 : binding.video.volume;
                const destination = audioContext.createMediaStreamDestination();
                source.connect(gainNode);
                gainNode.connect(destination);

                const volumeChangeListener = () => {
                    gainNode.gain.value = binding.video.muted ? 0 : binding.video.volume;
                };
                binding.video.addEventListener('volumechange', volumeChangeListener);
                binding.audioContext = audioContext;
                binding.audioVolumeChangeListener = volumeChangeListener;
                recordingStream = destination.stream;
            }

            binding.audioStream = recordingStream;
            resolve(recordingStream);
        } catch (e) {
            reject(e);
        }
    });
}

function existingActiveAudioStream(binding: VideoBinding) {
    if (binding.audioStream === undefined) {
        return undefined;
    }

    return binding.audioStream.active ? binding.audioStream : undefined;
}

export async function sendAudioBase64(binding: VideoBinding, base64: string, requestId: string, encodeAsMp3: boolean) {
    if (encodeAsMp3) {
        const encodeMp3Command: VideoToExtensionCommand<EncodeMp3InServiceWorkerMessage> = {
            sender: 'asbplayer-video',
            message: {
                command: 'encode-mp3',
                base64,
                extension: 'webm',
            },
            src: binding._registeredVideoSrc,
        };
        base64 = await browser.runtime.sendMessage(encodeMp3Command);
    }

    const command: VideoToExtensionCommand<AudioBase64Message> = {
        sender: 'asbplayer-video',
        message: {
            command: 'audio-base64',
            base64,
            requestId,
        },
        src: binding._registeredVideoSrc,
    };

    browser.runtime.sendMessage(command);
}

export function notifyRequestingActiveTabPermission(binding: VideoBinding, requesting: boolean) {
    const command: VideoToExtensionCommand<RequestingActiveTabPermsisionMessage> = {
        sender: 'asbplayer-video',
        message: {
            command: 'requesting-active-tab-permission',
            requesting,
        },
        src: binding._registeredVideoSrc,
    };

    browser.runtime.sendMessage(command);
}
