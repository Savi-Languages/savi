import { FileModel } from '@/lib';
import { isFirefox } from '../../browser-detection';
import { type AudioClipEventCallbacks, invokeCallbacks, type ExperimentalAudioElement } from './source';

export class ClippingCancelledError extends Error {}

export class FileAudioClipper {
    private readonly _file: FileModel;
    private readonly _start: number;
    private readonly _end: number;
    private readonly _playbackRate: number;
    private readonly _recorderMimeType: string;
    private readonly _trackId?: string;
    private _clippingAudioElement?: HTMLAudioElement;
    private _clippingAudibly?: boolean;
    private _clippingAudioReject?: (error: Error) => void;
    private _stopClippingTimeout?: NodeJS.Timeout;
    private _playingAudioElement?: HTMLAudioElement;
    private _stopAudioTimeout?: NodeJS.Timeout;
    private _blob?: Blob;
    private _blobPromise?: Promise<Blob>;
    private _callbacks: AudioClipEventCallbacks;

    constructor(
        file: FileModel,
        start: number,
        end: number,
        playbackRate: number,
        recorderMimeType: string,
        callbacks: AudioClipEventCallbacks,
        trackId?: string
    ) {
        this._file = file;
        this._start = start;
        this._end = end;
        this._playbackRate = playbackRate;
        this._recorderMimeType = recorderMimeType;
        this._callbacks = callbacks;
        this._trackId = trackId;
    }

    latestBlobPromise(): Promise<Blob> | undefined {
        return this._blobPromise;
    }

    get isPlayingAudibly(): boolean {
        return (
            (!isFirefox && this._clippingAudioElement !== undefined && this._clippingAudibly === true) ||
            this._playingAudioElement !== undefined
        );
    }

    get isRecordingSilently(): boolean {
        return this._clippingAudioElement !== undefined && this._clippingAudibly === false;
    }

    get finishedRecording(): boolean {
        return this._blob !== undefined;
    }

    async play() {
        if (this._playingAudioElement) {
            this._stopPlayingAudio();
            invokeCallbacks('pause', this._callbacks);
            return;
        }

        if (this._blob) {
            const audio = await this._audioElement(URL.createObjectURL(this._blob), false);
            audio.currentTime = 0;
            await audio.play();
            invokeCallbacks('play', this._callbacks);
            this._playingAudioElement = audio;
        } else {
            const audio = await this._audioElement(this._file.blobUrl, true);
            audio.oncanplay = async (e) => {
                audio.play();
                invokeCallbacks('play', this._callbacks);
                audio.oncanplay = null;
            };
            this._playingAudioElement = audio;
        }

        this._stopAudioTimeout = setTimeout(
            () => {
                if (this._playingAudioElement !== undefined) {
                    this._stopAudio(this._playingAudioElement, true);
                    invokeCallbacks('pause', this._callbacks);
                    this._playingAudioElement = undefined;
                }

                this._stopAudioTimeout = undefined;
            },
            (this._end - this._start) / this._playbackRate + 100
        );
    }

    async clip(audible: boolean): Promise<Blob> {
        this._stopClippingAudio();
        this._clippingAudibly = audible;
        this._blobPromise = new Promise(async (resolve, reject) => {
            try {
                const audio = await this._audioElement(this._file.blobUrl, true);
                audio.oncanplay = async (e) => {
                    audio.oncanplay = null;

                    if (!audible) {
                        // Direct audio to destination other than speakers
                        const audioContext = new AudioContext();
                        const destination = audioContext.createMediaStreamDestination();
                        const source = audioContext.createMediaElementSource(audio);
                        source.connect(destination);
                    }

                    await audio.play();

                    if (audible) {
                        invokeCallbacks('play', this._callbacks);
                    }

                    const stream = this._captureStream(audio);
                    const recorder = new MediaRecorder(stream, { mimeType: this._recorderMimeType });
                    const chunks: BlobPart[] = [];

                    recorder.ondataavailable = (e) => {
                        chunks.push(e.data);
                    };

                    let finished = false;

                    recorder.onstop = (e) => {
                        if (finished) {
                            this._blob = new Blob(chunks, { type: this._recorderMimeType });
                            resolve(this._blob);
                        }
                    };

                    recorder.start();

                    this._clippingAudioReject = reject;
                    this._clippingAudioElement = audio;
                    this._stopClippingTimeout = setTimeout(
                        () => {
                            this._stopAudio(audio, false);
                            this._clippingAudioElement = undefined;
                            this._stopClippingTimeout = undefined;
                            this._clippingAudioReject = undefined;
                            finished = true;
                            recorder.stop();
                            for (const track of stream.getAudioTracks()) {
                                track.stop();
                            }
                        },
                        (this._end - this._start) / this._playbackRate + 100
                    );
                };
            } catch (e) {
                reject(e);
            }
        });
        return this._blobPromise;
    }

    stop() {
        if (this._playingAudioElement) {
            this._stopPlayingAudio();
            invokeCallbacks('pause', this._callbacks);
        }

        if (this._clippingAudioElement) {
            this._stopClippingAudio();
            invokeCallbacks('pause', this._callbacks);
        }
    }

    private _stopClippingAudio() {
        if (!this._clippingAudioElement) {
            return;
        }

        this._stopAudio(this._clippingAudioElement, false);
        clearTimeout(this._stopClippingTimeout!);
        this._clippingAudioReject?.(new ClippingCancelledError());
        this._clippingAudioElement = undefined;
        this._stopClippingTimeout = undefined;
        this._clippingAudioReject = undefined;
        this._blobPromise = undefined;
    }

    private _stopPlayingAudio() {
        if (!this._playingAudioElement) {
            return;
        }

        this._stopAudio(this._playingAudioElement, true);
        clearTimeout(this._stopAudioTimeout!);
        this._playingAudioElement = undefined;
        this._stopAudioTimeout = undefined;
    }

    private _audioElement(blobUrl: string, selectTrack: boolean): Promise<ExperimentalAudioElement> {
        const audio = new Audio() as ExperimentalAudioElement;
        audio.preload = 'auto';
        audio.src = blobUrl;

        return new Promise((resolve, reject) => {
            const t0 = Date.now();
            const interval = setInterval(() => {
                if (
                    (audio.seekable.length > 0 && audio.seekable.end(0) === audio.duration) ||
                    Date.now() - t0 >= 5_000
                ) {
                    if (selectTrack && this._trackId && audio.audioTracks && audio.audioTracks.length > 0) {
                        // @ts-ignore
                        for (const t of audio.audioTracks) {
                            t.enabled = this._trackId === t.id;
                        }
                    }
                    audio.onerror = () => {
                        reject(audio.error?.message ?? 'Could not load audio');
                    };
                    audio.currentTime = this._start / 1000;
                    audio.playbackRate = this._playbackRate;
                    clearInterval(interval);
                    resolve(audio);
                }
            }, 100);
        });
    }

    private _stopAudio(audio: HTMLAudioElement, revokeBlobUrl: boolean) {
        audio.pause();
        const src = audio.src;
        audio.removeAttribute('src');
        audio.load();

        if (revokeBlobUrl) {
            URL.revokeObjectURL(src);
        }
    }

    private _captureStream(audio: ExperimentalAudioElement) {
        let stream: MediaStream | undefined;

        if (typeof audio.captureStream === 'function') {
            stream = audio.captureStream();
        }

        if (typeof audio.mozCaptureStream === 'function') {
            stream = audio.mozCaptureStream();
        }

        if (stream === undefined) {
            throw new Error('Unable to capture stream from audio');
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

        return audioStream;
    }
}
