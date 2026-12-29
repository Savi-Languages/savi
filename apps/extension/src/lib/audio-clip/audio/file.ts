import { AudioErrorCode, FileModel } from '@/lib';
import { isActiveBlobUrl } from '../../blob-url';
import {
    type AudioData,
    type AudioClipEventCallbacks,
    recorderConfiguration,
    makeFileName,
    type AudioClipEvent,
    removeCallback,
    invokeCallbacks,
} from './source';
import { FileAudioClipper, ClippingCancelledError } from './clipper';

export class FileAudioData implements AudioData {
    private readonly _file: FileModel;
    private readonly _name: string;
    private readonly _start: number;
    private readonly _end: number;
    private readonly _playbackRate: number;
    private readonly _recordAudibly: boolean;
    private readonly _trackId?: string;
    private readonly _extension: string;
    private readonly _recorderMimeType: string;
    private _callbacks: AudioClipEventCallbacks;

    private _blobClipper: FileAudioClipper;
    private _playClipper?: FileAudioClipper;

    constructor(
        file: FileModel,
        start: number,
        end: number,
        playbackRate: number,
        recordAudibly: boolean,
        trackId?: string,
        callbacks?: AudioClipEventCallbacks
    ) {
        const [recorderMimeType, recorderExtension] = recorderConfiguration();
        this._recorderMimeType = recorderMimeType;
        this._file = file;
        this._name = makeFileName(file.name, start);
        this._start = start;
        this._end = end;
        this._playbackRate = playbackRate;
        this._recordAudibly = recordAudibly;
        this._trackId = trackId;
        this._callbacks = callbacks ?? { play: [], pause: [] };
        this._extension = recorderExtension;
        this._blobClipper = new FileAudioClipper(
            file,
            start,
            end,
            playbackRate,
            recorderMimeType,
            this._callbacks,
            trackId
        );
    }

    get name(): string {
        return this._name;
    }

    get extension(): string {
        return this._extension;
    }

    get start() {
        return this._start;
    }

    get end() {
        return this._end;
    }

    async base64() {
        return new Promise<string>(async (resolve, reject) => {
            var reader = new FileReader();
            const blob = await this.blob();
            reader.readAsDataURL(blob);
            reader.onloadend = () => {
                const result = reader.result as string;
                const base64 = result.substring(result.indexOf(',') + 1);
                resolve(base64);
            };
        });
    }

    get playing() {
        return this._playClipper?.isPlayingAudibly ?? false;
    }

    onEvent(event: AudioClipEvent, callback: () => void) {
        this._callbacks[event].push(callback);
        return () => {
            removeCallback(this._callbacks[event], callback);
        };
    }

    async play() {
        if (this._blobClipper.isPlayingAudibly) {
            this._blobClipper.stop();
            invokeCallbacks('pause', this._callbacks);
        } else if (this._playClipper?.isPlayingAudibly) {
            this._playClipper.stop();
            invokeCallbacks('pause', this._callbacks);
        } else if (this._blobClipper.isRecordingSilently) {
            this._playClipper =
                this._playClipper ??
                new FileAudioClipper(
                    this._file,
                    this._start,
                    this._end,
                    this._playbackRate,
                    this._recorderMimeType,
                    this._callbacks,
                    this._trackId
                );
            this._playClipper.play();
            invokeCallbacks('play', this._callbacks);
        } else if (this._blobClipper.finishedRecording) {
            this._blobClipper.play();
            invokeCallbacks('play', this._callbacks);
            this._playClipper = undefined;
        } else {
            this._blobClipper
                .clip(true)
                .then(() => {
                    invokeCallbacks('pause', this._callbacks);
                })
                .catch((e) => {
                    if (!(e instanceof ClippingCancelledError)) {
                        console.error(e);
                    }
                });
            invokeCallbacks('play', this._callbacks);
        }
    }

    stop() {
        this._blobClipper.stop();
        this._playClipper?.stop();
        invokeCallbacks('pause', this._callbacks);
    }

    async blob() {
        return this._blobClipper.latestBlobPromise() ?? this._blobClipper.clip(this._recordAudibly);
    }

    slice(start: number, end: number) {
        return new FileAudioData(this._file, start, end, this._playbackRate, this._recordAudibly, this._trackId);
    }

    isSliceable() {
        return true;
    }

    get error() {
        if (this._file.blobUrl) {
            return isActiveBlobUrl(this._file.blobUrl) ? undefined : AudioErrorCode.fileLinkLost;
        }

        return undefined;
    }
}
