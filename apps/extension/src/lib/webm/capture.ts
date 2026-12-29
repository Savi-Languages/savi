import { CancelledMediaFragmentDataRenderingError, minWebmMediaFragmentDurationMs } from '../media-fragment';

export const videoSeekEpsilonSeconds = 0.001;
export const defaultCaptureFrameRate = 24;
const minWebmVideoBitsPerSecond = 1_000_000;
const maxWebmVideoBitsPerSecond = 24_000_000;
const minVp9WebmVideoBitsPerSecond = 2_000_000;
export const webmRenderTimeoutMs = 20_000;
export const videoSeekTimeoutMs = 3_000;
export const frameRenderWatchdogTimeoutMs = 10_000;

export const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

export const durationFromInterval = (startTimestamp: number, endTimestamp: number) => {
    const duration = Math.abs(endTimestamp - startTimestamp);
    return Math.max(minWebmMediaFragmentDurationMs, duration);
};

export const normalizeDimension = (value: number) => {
    const floored = Math.max(1, Math.floor(value));

    if (floored <= 2) {
        return floored;
    }

    return floored - (floored % 2);
};

export const targetBitsPerPixelForMimeType = (mimeType: string) => {
    const normalizedMimeType = mimeType.toLowerCase();

    if (normalizedMimeType.includes('av1')) {
        return 0.04;
    }

    if (normalizedMimeType.includes('vp9')) {
        return 0.06;
    }

    return 0.1;
};

export const minBitsPerSecondForMimeType = (mimeType: string) => {
    if (mimeType.toLowerCase().includes('vp9')) {
        return minVp9WebmVideoBitsPerSecond;
    }

    return minWebmVideoBitsPerSecond;
};

export const estimateVideoBitsPerSecond = (width: number, height: number, frameRate: number, mimeType: string) => {
    const estimated = Math.round(width * height * frameRate * targetBitsPerPixelForMimeType(mimeType));
    return clamp(estimated, minBitsPerSecondForMimeType(mimeType), maxWebmVideoBitsPerSecond);
};

export const blobToDataUrl = async (blob: Blob): Promise<string> =>
    await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result as string);
        reader.onerror = () => reject(reader.error ?? new Error('Could not read blob as data URL'));
        reader.readAsDataURL(blob);
    });

export const errorFromAbortSignal = (abortSignal: AbortSignal) => {
    const abortSignalWithReason = abortSignal as AbortSignal & { reason?: unknown };
    const reason = abortSignalWithReason.reason;

    if (reason instanceof Error) {
        return reason;
    }

    return new CancelledMediaFragmentDataRenderingError();
};

export const throwIfAborted = (abortSignal: AbortSignal) => {
    if (abortSignal.aborted) {
        throw errorFromAbortSignal(abortSignal);
    }
};

export type RenderCanvasContext = {
    canvas: HTMLCanvasElement;
    ctx: CanvasRenderingContext2D;
};

export type CaptureStreamSetup = {
    stream: MediaStream;
    captureTrack?: CanvasCaptureMediaStreamTrack;
};

export type RecorderSetup = {
    recorder: MediaRecorder;
    recorderStarted: Promise<void>;
    stopRecorder: Promise<Blob>;
};

export type FrameLoopSetup = {
    video: HTMLVideoElement;
    ctx: CanvasRenderingContext2D;
    width: number;
    height: number;
    captureTrack?: CanvasCaptureMediaStreamTrack;
    startTimestampMs: number;
    targetEndTimestampMs: number;
    fallbackFrameDelayMs: number;
    renderWatchdogTimeoutMs: number;
    pauseCapture?: () => void;
    resumeCapture?: () => void;
    abortSignal: AbortSignal;
};

export type WebmCaptureSettings = {
    sourceWidth: number;
    sourceHeight: number;
    outputWidth: number;
    outputHeight: number;
    startTimestampMs: number;
    endTimestampMs: number;
    durationMs: number;
    captureFrameRate: number;
    fallbackFrameDelayMs: number;
    targetBitsPerPixel: number;
    minBitsPerSecond: number;
    videoBitsPerSecond: number;
    renderWatchdogTimeoutMs: number;
};

export type FrameSchedulerMode = 'video-frame-callback' | 'animation-frame';

export type CaptureRunSetup = {
    video: HTMLVideoElement;
    canvas: HTMLCanvasElement;
    ctx: CanvasRenderingContext2D;
    settings: WebmCaptureSettings;
    mimeType: string;
    abortSignal: AbortSignal;
};

export type WebmCaptureLogSettings = WebmCaptureSettings & {
    mimeType: string;
    captureMode: 'manual-request-frame' | 'timed-capture-stream';
};

export type OwnedRenderResources = {
    video?: HTMLVideoElement;
    canvas?: HTMLCanvasElement;
    ctx?: CanvasRenderingContext2D;
};
