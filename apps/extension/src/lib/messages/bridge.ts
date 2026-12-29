import { SubtitleModel, CardModel, MobileOverlayModel, CopyHistoryItem, IndexedSubtitleModel } from '../model';
import type { Message, MessageWithId } from './session';

export interface RequestSubtitlesResponse {
    subtitles: IndexedSubtitleModel[];
    subtitleFileNames: string[];
}

export interface RequestCurrentSubtitleResponse {
    readonly currentSubtitle: SubtitleModel | null;
    readonly currentSubtitleIndex: number | null;
}

export interface JumpToSubtitleMessage extends Message {
    readonly command: 'jump-to-subtitle';
    readonly subtitle: SubtitleModel;
    readonly subtitleFileName: string;
}

export interface DownloadImageMessage extends Message, CardModel {
    readonly command: 'download-image';
}

export interface DownloadAudioMessage extends Message, CardModel {
    readonly command: 'download-audio';
}

export interface NotifyErrorMessage extends Message {
    readonly command: 'notify-error';
    readonly message: string;
}

export interface RequestMobileOverlayModelMessage extends Message {
    readonly command: 'request-mobile-overlay-model';
}

export interface UpdateMobileOverlayModelMessage extends Message {
    readonly command: 'update-mobile-overlay-model';
    readonly model: MobileOverlayModel;
}

export interface CurrentTabMessage extends Message {
    readonly command: 'current-tab';
}

export interface NotificationDialogMessage extends Message {
    readonly command: 'notification-dialog';
    readonly titleLocKey: string;
    readonly messageLocKey: string;
}

export interface HiddenMessage extends Message {
    readonly command: 'hidden';
}

export interface RequestCopyHistoryMessage extends MessageWithId {
    readonly command: 'request-copy-history';
    readonly count: number;
}

export interface RequestCopyHistoryResponse {
    readonly copyHistoryItems: CopyHistoryItem[];
}

export interface SaveCopyHistoryMessage extends MessageWithId {
    readonly command: 'save-copy-history';
    readonly copyHistoryItems: CopyHistoryItem[];
}

export interface DeleteCopyHistoryMessage extends MessageWithId {
    readonly command: 'delete-copy-history';
    readonly ids: string[];
}

export interface ClearCopyHistoryMessage extends MessageWithId {
    readonly command: 'clear-copy-history';
}
