import {
    CancelledMediaFragmentDataRenderingError,
    createVideoElement,
    disposeVideoElement,
    makeMediaFragmentFileName,
    type MediaFragmentData,
    preferredWebmMediaFragmentMimeType,
    mediaFragmentErrorForFile,
} from './media-fragment';
import { FileModel, MediaFragmentErrorCode } from './model';
import { WebmRecorder } from './webm/WebmRecorder';
import {
    type OwnedRenderResources,
    durationFromInterval,
    blobToDataUrl,
    throwIfAborted,
    type WebmCaptureSettings,
    clamp,
    defaultCaptureFrameRate,
    targetBitsPerPixelForMimeType,
    minBitsPerSecondForMimeType,
    estimateVideoBitsPerSecond,
    frameRenderWatchdogTimeoutMs,
    type CaptureRunSetup,
    webmRenderTimeoutMs,
    type RenderCanvasContext,
    normalizeDimension,
} from './webm/capture';

export class WebmFileMediaFragmentData extends WebmRecorder implements MediaFragmentData {
    private readonly _file: FileModel;
    private readonly _startTimestamp: number;
    private readonly _durationMs: number;
    private readonly _maxWidth: number;
    private readonly _maxHeight: number;
    private readonly _baseName: string;
    private _video?: HTMLVideoElement;
    private _canvas?: HTMLCanvasElement;
    private _ctx?: CanvasRenderingContext2D;
    private _blobPromise?: Promise<Blob>;
    private _renderAbortController?: AbortController;
    private _cachedBlob?: Blob;
    private _disposed = false;

    constructor(
        file: FileModel,
        startTimestamp: number,
        endTimestamp: number,
        maxWidth: number,
        maxHeight: number,
        resources?: OwnedRenderResources
    ) {
        super();
        this._file = file;
        this._startTimestamp = Math.max(0, startTimestamp);
        this._durationMs = durationFromInterval(startTimestamp, endTimestamp);
        this._maxWidth = maxWidth;
        this._maxHeight = maxHeight;
        this._baseName = makeMediaFragmentFileName(file.name, this._startTimestamp);
        this._video = resources?.video;
        this._canvas = resources?.canvas;
        this._ctx = resources?.ctx;
    }

    get name() {
        return `${this._baseName}.webm`;
    }

    get timestamp() {
        return this._startTimestamp;
    }

    get endTimestamp() {
        return this._startTimestamp + this._durationMs;
    }

    get extension() {
        return 'webm';
    }

    get error(): MediaFragmentErrorCode | undefined {
        return mediaFragmentErrorForFile(this._file);
    }

    atTimestamp(timestamp: number) {
        if (timestamp === this._startTimestamp) {
            return this;
        }

        // If render is active, dispose old resources when cancellation settles.
        // Otherwise transfer ownership to the new timestamp instance.
        if (this._blobPromise) {
            this.dispose();
            return new WebmFileMediaFragmentData(
                this._file,
                timestamp,
                timestamp + this._durationMs,
                this._maxWidth,
                this._maxHeight
            );
        }

        const resources = this._takeResources();
        return new WebmFileMediaFragmentData(
            this._file,
            timestamp,
            timestamp + this._durationMs,
            this._maxWidth,
            this._maxHeight,
            resources
        );
    }

    get canChangeTimestamp() {
        return true;
    }

    async base64() {
        const dataUrl = await this.dataUrl();
        return dataUrl.substring(dataUrl.indexOf(',') + 1);
    }

    async dataUrl() {
        return await blobToDataUrl(await this.blob());
    }

    async blob(): Promise<Blob> {
        if (this._disposed) {
            throw new CancelledMediaFragmentDataRenderingError();
        }

        if (this._cachedBlob) {
            return this._cachedBlob;
        }

        if (this._blobPromise) {
            return this._blobPromise;
        }

        const renderAbortController = new AbortController();
        this._renderAbortController = renderAbortController;

        const blobPromise = this._renderWebmLocked(renderAbortController.signal)
            .then((blob) => {
                this._cachedBlob = blob;
                return blob;
            })
            .catch((error) => {
                this._blobPromise = undefined;
                throw error;
            })
            .finally(() => {
                if (this._renderAbortController === renderAbortController) {
                    this._renderAbortController = undefined;
                }

                if (this._disposed) {
                    this._disposeResources();
                }
            });

        this._blobPromise = blobPromise;
        return blobPromise;
    }

    private async _renderWebmLocked(abortSignal: AbortSignal): Promise<Blob> {
        throwIfAborted(abortSignal);

        const mimeType = this._resolveMimeType();
        const video = await this._videoElement(this._file);
        const settings = this._captureSettings(video, mimeType);
        const { canvas, ctx } = this._setupCanvasContext(video, settings.outputWidth, settings.outputHeight);

        return await this._captureBlob({
            video,
            canvas,
            ctx,
            settings,
            mimeType,
            abortSignal,
        });
    }

    private _resolveMimeType() {
        const mimeType = preferredWebmMediaFragmentMimeType();
        if (!mimeType || typeof MediaRecorder === 'undefined') {
            throw new Error('WebM capture is not supported in this browser');
        }

        console.info(`[MediaFragment] Using WebM codec: ${mimeType}`);
        if (!mimeType.includes('av1')) {
            console.info(`[MediaFragment] WebM codec fallback triggered: preferred AV1 unavailable, using ${mimeType}`);
        }

        return mimeType;
    }

    private _captureSettings(video: HTMLVideoElement, mimeType: string): WebmCaptureSettings {
        const { width, height } = this._dimensions(video);
        const maxVideoDurationMs = Number.isFinite(video.duration)
            ? Math.max(0, video.duration * 1000)
            : this._startTimestamp + this._durationMs;
        const startTimestampMs = clamp(this._startTimestamp, 0, maxVideoDurationMs);
        const endTimestampMs = clamp(startTimestampMs + this._durationMs, startTimestampMs, maxVideoDurationMs);
        const captureFrameRate = defaultCaptureFrameRate;

        return {
            sourceWidth: video.videoWidth,
            sourceHeight: video.videoHeight,
            outputWidth: width,
            outputHeight: height,
            startTimestampMs,
            endTimestampMs,
            durationMs: Math.max(0, endTimestampMs - startTimestampMs),
            captureFrameRate,
            fallbackFrameDelayMs: Math.max(1, Math.round(1000 / captureFrameRate)),
            targetBitsPerPixel: targetBitsPerPixelForMimeType(mimeType),
            minBitsPerSecond: minBitsPerSecondForMimeType(mimeType),
            videoBitsPerSecond: estimateVideoBitsPerSecond(width, height, captureFrameRate, mimeType),
            // Per-frame stall watchdog (not a total render budget).
            renderWatchdogTimeoutMs: frameRenderWatchdogTimeoutMs,
        };
    }

    private async _captureBlob({
        video,
        canvas,
        ctx,
        settings,
        mimeType,
        abortSignal,
    }: CaptureRunSetup): Promise<Blob> {
        const chunks: BlobPart[] = [];
        let stream: MediaStream | undefined;
        let mediaRecorder: MediaRecorder | undefined;
        let stopRecorder: Promise<Blob> | undefined;
        let recorderStarted: Promise<void> | undefined;
        let captureTrack: CanvasCaptureMediaStreamTrack | undefined;
        let timeoutId: ReturnType<typeof setTimeout> | undefined;

        try {
            const renderPromise = (async () => {
                const captureStreamSetup = this._setupCaptureStream(canvas, settings.captureFrameRate);
                stream = captureStreamSetup.stream;
                captureTrack = captureStreamSetup.captureTrack;

                this._logWebmCaptureSettings({
                    ...settings,
                    mimeType,
                    captureMode: captureTrack ? 'manual-request-frame' : 'timed-capture-stream',
                });

                const recorderSetup = this._setupRecorder(stream, mimeType, settings.videoBitsPerSecond, chunks);
                mediaRecorder = recorderSetup.recorder;
                recorderStarted = recorderSetup.recorderStarted;
                stopRecorder = recorderSetup.stopRecorder;

                await this._seekVideo(video, settings.startTimestampMs / 1000, abortSignal);
                this._prepareVideoForCapture(video);

                mediaRecorder.start();
                if (mediaRecorder.state !== 'recording') {
                    await recorderStarted;
                }

                await this._runFrameLoop({
                    video,
                    ctx,
                    width: settings.outputWidth,
                    height: settings.outputHeight,
                    captureTrack,
                    startTimestampMs: settings.startTimestampMs,
                    targetEndTimestampMs: settings.endTimestampMs,
                    fallbackFrameDelayMs: settings.fallbackFrameDelayMs,
                    renderWatchdogTimeoutMs: settings.renderWatchdogTimeoutMs,
                    pauseCapture: () => this._pauseRecorder(mediaRecorder),
                    resumeCapture: () => this._resumeRecorder(mediaRecorder),
                    abortSignal,
                });

                const blob = await this._stopAndFlushRecorder(mediaRecorder, stopRecorder);
                if (!blob || blob.size <= 0) {
                    throw new Error('Could not encode WebM from local video');
                }

                mediaRecorder = undefined;
                stopRecorder = undefined;
                return blob;
            })();
            const timeoutPromise = new Promise<never>((_, reject) => {
                timeoutId = setTimeout(() => {
                    const error = new Error(`WebM rendering timed out after ${webmRenderTimeoutMs}ms`);
                    this._cancelRendering();
                    reject(error);
                }, webmRenderTimeoutMs);
            });

            return await Promise.race([renderPromise, timeoutPromise]);
        } finally {
            if (timeoutId !== undefined) {
                clearTimeout(timeoutId);
            }

            video.pause();

            await this._stopAndFlushRecorder(mediaRecorder, stopRecorder).catch(() => undefined);

            if (stream) {
                for (const track of stream.getTracks()) {
                    track.stop();
                }
            }
        }
    }

    private _setupCanvasContext(video: HTMLVideoElement, width: number, height: number): RenderCanvasContext {
        if (!this._canvas) {
            this._canvas = document.createElement('canvas');
        }

        const canvas = this._canvas;
        if (typeof canvas.captureStream !== 'function') {
            throw new Error('WebM capture stream is not supported in this browser');
        }

        canvas.width = width;
        canvas.height = height;

        if (!this._ctx) {
            this._ctx = canvas.getContext('2d') ?? undefined;
        }

        if (!this._ctx) {
            throw new Error('Could not create WebM capture canvas context');
        }

        const scalingRatio = Math.min(width / Math.max(1, video.videoWidth), height / Math.max(1, video.videoHeight));
        this._ctx.imageSmoothingEnabled = scalingRatio < 0.9;
        this._ctx.imageSmoothingQuality = 'medium';

        return {
            canvas,
            ctx: this._ctx,
        };
    }

    private _dimensions(video: HTMLVideoElement) {
        if (video.videoWidth <= 0 || video.videoHeight <= 0) {
            throw new Error('Could not determine source video dimensions for WebM capture');
        }

        const widthRatio = this._maxWidth <= 0 ? 1 : this._maxWidth / video.videoWidth;
        const heightRatio = this._maxHeight <= 0 ? 1 : this._maxHeight / video.videoHeight;
        const ratio = Math.min(1, Math.min(widthRatio, heightRatio));

        return {
            width: normalizeDimension(video.videoWidth * ratio),
            height: normalizeDimension(video.videoHeight * ratio),
        };
    }

    private async _videoElement(file: FileModel): Promise<HTMLVideoElement> {
        if (this._disposed) {
            throw new CancelledMediaFragmentDataRenderingError();
        }

        if (!this._video) {
            this._video = await createVideoElement(file.blobUrl);
        }

        return this._video;
    }

    private _cancelRendering() {
        if (this._renderAbortController && !this._renderAbortController.signal.aborted) {
            this._renderAbortController.abort(new CancelledMediaFragmentDataRenderingError());
        }
    }

    private _takeResources(): OwnedRenderResources {
        const resources: OwnedRenderResources = {
            video: this._video,
            canvas: this._canvas,
            ctx: this._ctx,
        };

        this._video = undefined;
        this._canvas = undefined;
        this._ctx = undefined;
        return resources;
    }

    private _disposeResources() {
        disposeVideoElement(this._video);
        this._video = undefined;
        this._canvas?.remove();
        this._canvas = undefined;
        this._ctx = undefined;
    }

    dispose() {
        this._disposed = true;
        this._cancelRendering();

        if (this._blobPromise) {
            this._blobPromise.finally(() => {
                if (this._disposed) {
                    this._disposeResources();
                }
            });
            return;
        }

        this._disposeResources();
    }
}
