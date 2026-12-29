import {
    type CaptureStreamSetup,
    type RecorderSetup,
    type FrameLoopSetup,
    throwIfAborted,
    type FrameSchedulerMode,
    errorFromAbortSignal,
    type WebmCaptureLogSettings,
    clamp,
    videoSeekTimeoutMs,
    videoSeekEpsilonSeconds,
} from './capture';

export abstract class WebmRecorder {
    protected _setupCaptureStream(canvas: HTMLCanvasElement, captureFrameRate: number): CaptureStreamSetup {
        let manualCaptureStream: MediaStream | undefined;
        try {
            manualCaptureStream = canvas.captureStream(0);
        } catch (_) {
            manualCaptureStream = undefined;
        }

        const manualCaptureTrack = manualCaptureStream?.getVideoTracks()[0] as
            | CanvasCaptureMediaStreamTrack
            | undefined;

        if (manualCaptureStream && manualCaptureTrack && typeof manualCaptureTrack.requestFrame === 'function') {
            return {
                stream: manualCaptureStream,
                captureTrack: manualCaptureTrack,
            };
        }

        console.info(
            `[MediaFragment] Capture-stream fallback triggered: requestFrame unavailable, using timed capture at ${captureFrameRate}fps`
        );

        for (const track of manualCaptureStream?.getTracks() ?? []) {
            track.stop();
        }

        return {
            stream: canvas.captureStream(captureFrameRate),
            captureTrack: undefined,
        };
    }

    protected _setupRecorder(
        stream: MediaStream,
        mimeType: string,
        videoBitsPerSecond: number,
        chunks: BlobPart[]
    ): RecorderSetup {
        const recorder = new MediaRecorder(stream, {
            mimeType,
            videoBitsPerSecond,
        });

        let resolveRecorderStarted: (() => void) | undefined;
        let rejectRecorderStarted: ((error: Error) => void) | undefined;
        const recorderStarted = new Promise<void>((resolve, reject) => {
            resolveRecorderStarted = resolve;
            rejectRecorderStarted = reject;
        });
        const stopRecorder = new Promise<Blob>((resolve, reject) => {
            recorder.onstart = () => {
                resolveRecorderStarted?.();
                resolveRecorderStarted = undefined;
                rejectRecorderStarted = undefined;
            };
            recorder.onerror = (event) => {
                const error = event.error;
                const recorderError =
                    error instanceof Error ? error : new Error(`Could not encode WebM: ${String(error)}`);
                rejectRecorderStarted?.(recorderError);
                resolveRecorderStarted = undefined;
                rejectRecorderStarted = undefined;
                reject(recorderError);
            };
            recorder.ondataavailable = (event) => {
                if (event.data.size > 0) {
                    chunks.push(event.data);
                }
            };
            recorder.onstop = () => resolve(new Blob(chunks, { type: mimeType }));
        });

        return {
            recorder,
            recorderStarted,
            stopRecorder,
        };
    }

    protected async _runFrameLoop({
        video,
        ctx,
        width,
        height,
        captureTrack,
        startTimestampMs,
        targetEndTimestampMs,
        fallbackFrameDelayMs,
        renderWatchdogTimeoutMs,
        pauseCapture,
        resumeCapture,
        abortSignal,
    }: FrameLoopSetup): Promise<void> {
        throwIfAborted(abortSignal);

        let videoFrameCallbackHandle: number | undefined;
        let animationFrameHandle: number | undefined;
        const pageVisible = () => typeof document === 'undefined' || document.visibilityState === 'visible';

        const clearScheduledFrame = () => {
            if (videoFrameCallbackHandle !== undefined && typeof video.cancelVideoFrameCallback === 'function') {
                video.cancelVideoFrameCallback(videoFrameCallbackHandle);
                videoFrameCallbackHandle = undefined;
            }

            if (animationFrameHandle !== undefined) {
                cancelAnimationFrame(animationFrameHandle);
                animationFrameHandle = undefined;
            }
        };

        const drawFrame = () => {
            ctx.drawImage(video, 0, 0, width, height);
            captureTrack?.requestFrame();
        };
        const frameSchedulerMode: FrameSchedulerMode =
            typeof video.requestVideoFrameCallback === 'function' ? 'video-frame-callback' : 'animation-frame';
        if (frameSchedulerMode !== 'video-frame-callback') {
            console.info('[MediaFragment] Frame-scheduler fallback triggered: using requestAnimationFrame');
        }
        const done = (mediaTimeSeconds?: number) => {
            const mediaTimeMs = (mediaTimeSeconds ?? video.currentTime) * 1000;
            // Fallback schedulers can observe a slightly stale currentTime, so bias the end threshold a bit earlier.
            const thresholdMs =
                mediaTimeSeconds === undefined
                    ? Math.max(startTimestampMs, targetEndTimestampMs - fallbackFrameDelayMs / 2)
                    : targetEndTimestampMs;
            return mediaTimeMs >= thresholdMs;
        };
        const schedule = (onFrame: (mediaTimeSeconds?: number) => void) => {
            if (frameSchedulerMode === 'video-frame-callback') {
                videoFrameCallbackHandle = video.requestVideoFrameCallback((_, metadata) =>
                    onFrame(metadata.mediaTime)
                );
                return;
            }

            if (frameSchedulerMode === 'animation-frame') {
                animationFrameHandle = requestAnimationFrame(() => onFrame());
            }
        };

        drawFrame();
        await video.play();
        throwIfAborted(abortSignal);

        try {
            await new Promise<void>((resolve, reject) => {
                let settled = false;
                let watchdogTimer: ReturnType<typeof setTimeout> | undefined;
                let waitingForVisibleTab = false;
                function onVideoError() {
                    fail(new Error(video.error?.message ?? 'Could not play video to capture WebM'));
                }
                function onVideoEnded() {
                    finish();
                }
                function onAbort() {
                    fail(errorFromAbortSignal(abortSignal));
                }
                function clearWatchdog() {
                    if (watchdogTimer !== undefined) {
                        clearTimeout(watchdogTimer);
                        watchdogTimer = undefined;
                    }
                }
                function cleanup() {
                    clearWatchdog();
                    clearScheduledFrame();
                    video.removeEventListener('error', onVideoError);
                    video.removeEventListener('ended', onVideoEnded);
                    abortSignal.removeEventListener('abort', onAbort);
                    if (typeof document !== 'undefined') {
                        document.removeEventListener('visibilitychange', onVisibilityChange);
                    }
                }
                function armWatchdog() {
                    clearWatchdog();
                    watchdogTimer = setTimeout(() => {
                        fail(new Error(`WebM rendering timed out after ${renderWatchdogTimeoutMs}ms`));
                    }, renderWatchdogTimeoutMs);
                }
                function pauseForHiddenTab() {
                    if (settled || waitingForVisibleTab) {
                        return;
                    }

                    waitingForVisibleTab = true;
                    clearWatchdog();
                    clearScheduledFrame();
                    pauseCapture?.();
                    video.pause();
                    console.info('[MediaFragment] Pausing WebM render while tab is hidden');
                }
                function resumeAfterHiddenTab() {
                    if (settled || !waitingForVisibleTab || !pageVisible()) {
                        return;
                    }

                    waitingForVisibleTab = false;
                    console.info('[MediaFragment] Resuming WebM render after tab became visible');
                    resumeCapture?.();
                    Promise.resolve(video.paused && !video.ended ? video.play() : undefined)
                        .then(() => {
                            if (settled) {
                                return;
                            }

                            if (abortSignal.aborted) {
                                fail(errorFromAbortSignal(abortSignal));
                                return;
                            }

                            if (done()) {
                                finish();
                                return;
                            }

                            armWatchdog();
                            schedule(onFrame);
                        })
                        .catch((error) => {
                            fail(
                                error instanceof Error
                                    ? error
                                    : new Error(`Could not resume WebM capture playback: ${String(error)}`)
                            );
                        });
                }
                function onVisibilityChange() {
                    if (pageVisible()) {
                        resumeAfterHiddenTab();
                    } else {
                        pauseForHiddenTab();
                    }
                }
                function finish() {
                    if (settled) {
                        return;
                    }

                    settled = true;
                    cleanup();
                    resolve();
                }
                function fail(error: Error) {
                    if (settled) {
                        return;
                    }

                    settled = true;
                    cleanup();
                    reject(error);
                }

                const onFrame = (mediaTimeSeconds?: number) => {
                    try {
                        if (abortSignal.aborted) {
                            fail(errorFromAbortSignal(abortSignal));
                            return;
                        }

                        if (!pageVisible()) {
                            pauseForHiddenTab();
                            return;
                        }

                        if (done(mediaTimeSeconds)) {
                            finish();
                            return;
                        }

                        drawFrame();

                        if (done(mediaTimeSeconds)) {
                            finish();
                            return;
                        }

                        armWatchdog();
                        schedule(onFrame);
                    } catch (error) {
                        fail(
                            error instanceof Error ? error : new Error(`Could not render WebM frame: ${String(error)}`)
                        );
                    }
                };

                video.addEventListener('error', onVideoError);
                video.addEventListener('ended', onVideoEnded);
                abortSignal.addEventListener('abort', onAbort, { once: true });
                if (typeof document !== 'undefined') {
                    document.addEventListener('visibilitychange', onVisibilityChange);
                }
                if (abortSignal.aborted) {
                    onAbort();
                    return;
                }

                if (!pageVisible()) {
                    pauseForHiddenTab();
                    return;
                }

                armWatchdog();
                schedule(onFrame);
            });
        } finally {
            clearScheduledFrame();
        }
    }

    protected _prepareVideoForCapture(video: HTMLVideoElement) {
        // Video element is owned by this class instance; capture can mutate playback state.
        video.muted = true;
        video.volume = 0;
        video.playbackRate = 1;
    }

    protected async _stopAndFlushRecorder(
        recorder: MediaRecorder | undefined,
        stopRecorder: Promise<Blob> | undefined
    ): Promise<Blob | undefined> {
        if (!recorder || !stopRecorder) {
            return undefined;
        }

        if (recorder.state !== 'inactive') {
            recorder.stop();
        }

        return await stopRecorder;
    }

    protected _pauseRecorder(recorder: MediaRecorder | undefined) {
        if (!recorder || recorder.state !== 'recording') {
            return;
        }

        recorder.pause();
    }

    protected _resumeRecorder(recorder: MediaRecorder | undefined) {
        if (!recorder || recorder.state !== 'paused') {
            return;
        }

        recorder.resume();
    }

    protected _logWebmCaptureSettings(settings: WebmCaptureLogSettings) {
        console.info('[MediaFragment] WebM capture settings', settings);
    }

    protected async _seekVideo(video: HTMLVideoElement, timestamp: number, abortSignal?: AbortSignal): Promise<void> {
        if (abortSignal) {
            throwIfAborted(abortSignal);
        }

        return await new Promise<void>((resolve, reject) => {
            const maxTimestamp = Number.isFinite(video.duration) ? video.duration : timestamp;
            const seekTo = clamp(timestamp, 0, maxTimestamp);
            let timeout: ReturnType<typeof setTimeout> | undefined;
            let settled = false;
            function onSeeked() {
                finish();
            }
            function onVideoError() {
                fail(new Error(video.error?.message ?? 'Could not seek video to create WebM'));
            }
            function onAbort() {
                if (abortSignal) {
                    fail(errorFromAbortSignal(abortSignal));
                }
            }
            function cleanup() {
                if (timeout !== undefined) {
                    clearTimeout(timeout);
                    timeout = undefined;
                }

                video.removeEventListener('seeked', onSeeked);
                video.removeEventListener('error', onVideoError);
                abortSignal?.removeEventListener('abort', onAbort);
            }
            function finish() {
                if (settled) {
                    return;
                }

                settled = true;
                cleanup();
                resolve();
            }
            function fail(error: Error) {
                if (settled) {
                    return;
                }

                settled = true;
                cleanup();
                reject(error);
            }
            video.addEventListener('seeked', onSeeked);
            video.addEventListener('error', onVideoError);
            if (abortSignal) {
                abortSignal.addEventListener('abort', onAbort, { once: true });
                if (abortSignal.aborted) {
                    onAbort();
                    return;
                }
            }

            timeout = setTimeout(() => {
                fail(new Error(`Video seek timed out after ${videoSeekTimeoutMs}ms`));
            }, videoSeekTimeoutMs);

            if (Math.abs(video.currentTime - seekTo) <= videoSeekEpsilonSeconds) {
                finish();
                return;
            }

            video.currentTime = seekTo;
        });
    }
}
