import { SubtitleModel, AnkiUiSavedState, PostMineAction, CardModel, CardTextFieldValues } from '../model';
import type { Message, ImageCaptureParams } from './session';

export interface RecordMediaAndForwardSubtitleMessage extends Message, CardTextFieldValues, ImageCaptureParams {
    readonly command: 'record-media-and-forward-subtitle';
    readonly subtitle: SubtitleModel;
    readonly surroundingSubtitles: SubtitleModel[];
    readonly url?: string;
    readonly subtitleFileName: string;
    readonly record: boolean;
    readonly screenshot: boolean;
    readonly postMineAction: PostMineAction;
    readonly audioPaddingStart: number;
    readonly audioPaddingEnd: number;
    readonly imageDelay: number;
    readonly playbackRate: number;
    readonly mediaTimestamp: number;
    readonly isBulkExport?: boolean;
}

export interface StartRecordingMediaMessage extends Message, ImageCaptureParams {
    readonly command: 'start-recording-media';
    readonly record: boolean;
    readonly mediaTimestamp: number;
    readonly screenshot: boolean;
    readonly postMineAction: PostMineAction;
    readonly imageDelay: number;
    readonly url?: string;
    readonly subtitleFileName: string;
}

export interface StopRecordingMediaMessage extends Message, ImageCaptureParams {
    readonly command: 'stop-recording-media';
    readonly postMineAction: PostMineAction;
    readonly startTimestamp: number;
    readonly endTimestamp: number;
    readonly playbackRate: number;
    readonly screenshot: boolean;
    readonly videoDuration: number;
    readonly url?: string;
    readonly subtitleFileName: string;
    readonly subtitle?: SubtitleModel;
    readonly surroundingSubtitles?: SubtitleModel[];
}

export interface CopyMessage extends Message, CardModel {
    readonly command: 'copy';
    readonly postMineAction?: PostMineAction;
}

export interface PublishCardMessage extends Message, CardModel {
    readonly command: 'publish-card';
}

export interface CopyToVideoMessage extends Message, CardTextFieldValues {
    readonly command: 'copy';
    readonly postMineAction: PostMineAction;
    readonly subtitle?: SubtitleModel;
    readonly surroundingSubtitles?: SubtitleModel[];
}

export interface CopySubtitleMessage extends Message, CardTextFieldValues {
    readonly command: 'copy-subtitle';
    readonly postMineAction: PostMineAction;
    readonly subtitle?: SubtitleModel;
    readonly surroundingSubtitles?: SubtitleModel[];
    readonly isBulkExport?: boolean;
}

export interface CopySubtitleWithAdditionalFieldsMessage extends Message, CardTextFieldValues {
    readonly command: 'copy-subtitle-with-additional-fields';
    readonly postMineAction: PostMineAction;
}

export interface TakeScreenshotMessage extends Message {
    readonly command: 'take-screenshot';
}

export interface TakeScreenshotFromExtensionMessage extends Message, ImageCaptureParams {
    readonly command: 'take-screenshot';
    readonly ankiUiState?: AnkiUiSavedState;
    readonly subtitleFileName: string;
    readonly mediaTimestamp: number;
}

export interface TakeScreenshotToVideoPlayerMessage extends Message {
    readonly command: 'takeScreenshot';
}

export interface CardUpdatedMessage extends Message, CardModel {
    readonly command: 'card-updated';
    readonly cardName: string;
}

export interface CardUpdatedDialogMessage extends Message {
    readonly command: 'card-updated-dialog';
}

export interface CardExportedMessage extends Message, CardModel {
    readonly command: 'card-exported';
    readonly cardName: string;
    readonly isBulkExport?: boolean;
    readonly skippedDuplicate?: boolean;
    readonly exportError?: string;
}

export interface CardExportedDialogMessage extends Message {
    readonly command: 'card-exported-dialog';
}

export interface CardSavedMessage extends Message, CardModel {
    readonly command: 'card-saved';
    readonly cardName: string;
}

export interface ScreenshotTakenMessage extends Message {
    readonly command: 'screenshot-taken';
    readonly ankiUiState?: AnkiUiSavedState;
}

export interface ShowAnkiUiMessage extends Message, CardModel {
    readonly command: 'show-anki-ui';
    readonly id: string;
}

export interface ShowCardSelectUiMessage extends Message, CardModel {
    readonly command: 'show-card-select-ui';
}

export interface RecordingStartedMessage extends Message {
    readonly command: 'recording-started';
}

export interface RecordingFinishedMessage extends Message {
    readonly command: 'recording-finished';
}

export interface RerecordMediaMessage extends Message {
    readonly command: 'rerecord-media';
    readonly duration: number;
    readonly uiState: AnkiUiSavedState;
    readonly audioPaddingStart: number;
    readonly audioPaddingEnd: number;
    readonly playbackRate: number;
    readonly timestamp: number;
    readonly subtitleFileName: string;
}

export interface ToggleRecordingMessage extends Message {
    readonly command: 'toggle-recording';
}
