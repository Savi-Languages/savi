import type { AnkiSettings, MiscSettings } from '../settings/settings';
import type { OnlineSubtitleSourceConfig } from '../global-state';
import { AnkiUiSavedState, ConfirmedVideoDataSubtitleTrack, AnkiDialogSettings, AnkiExportMode } from '../model';
import type { Message, MessageWithId } from './session';
import type { SerializedSubtitleFile } from './playback';

export interface FinishedAnkiDialogRequestToVideoMessage extends Message {
    readonly command: 'finishedAnkiDialogRequest';
    readonly resume: boolean;
}

export interface AnkiSettingsToVideoMessage extends Message {
    readonly command: 'ankiSettings';
    readonly value: AnkiSettings;
}

export interface AnkiDialogSettingsMessage extends Message {
    readonly command: 'settings';
    readonly settings: AnkiDialogSettings;
    readonly activeProfile?: string;
    readonly profiles?: { name: string }[];
}

export interface ActiveProfileMessage extends Message {
    readonly command: 'activeProfile';
    readonly profile?: string;
}

export interface AnkiDialogDismissedQuickSelectFtueMessage extends Message {
    readonly command: 'dismissedQuickSelectFtue';
}

export interface MiscSettingsToVideoMessage extends Message {
    readonly command: 'miscSettings';
    readonly value: MiscSettings;
}

export interface AnkiUiBridgeRewindMessage extends Message {
    readonly command: 'rewind';
    readonly uiState: AnkiUiSavedState;
}

export interface AnkiUiBridgeResumeMessage extends Message {
    readonly command: 'resume';
    readonly uiState: AnkiUiSavedState;
    readonly cardExported: boolean;
}

export interface AnkiUiBridgeRerecordMessage extends Message {
    readonly command: 'rerecord';
    readonly uiState: AnkiUiSavedState;
    readonly recordStart: number;
    readonly recordEnd: number;
}

export interface AnkiUiBridgeExportedMessage extends Message {
    readonly command: 'exported';
    readonly mode: AnkiExportMode;
}

export interface VideoDataUiBridgeConfirmMessage extends Message {
    readonly command: 'confirm';
    readonly data: ConfirmedVideoDataSubtitleTrack[];
    readonly shouldRememberTrackChoices: boolean;
    readonly syncWithAsbplayerId?: string;
}

export interface VideoDataUiBridgeOpenFileMessage extends Message {
    readonly command: 'openFile';
    readonly subtitles: SerializedSubtitleFile[];
}

export interface VideoDataUiBridgeSetOnlineSubtitleSourceConfigMessage extends Message {
    readonly command: 'setOnlineSubtitleSourceConfig';
    readonly state: Partial<OnlineSubtitleSourceConfig>;
}

/** SV-44: the picker's manual OpenSubtitles search. The user typed a name for
 *  a video we could not identify (a local file, an unrecognized site), so this
 *  carries their term verbatim — the automatic relevance check is deliberately
 *  skipped for it, since the user is the better authority on what they are
 *  watching.
 *
 *  Goes over the picker BRIDGE, not `browser.runtime`, and extends
 *  `MessageWithId` for the reply. The picker is a `srcdoc` iframe, which
 *  inherits the PAGE's origin rather than the extension's — so it has no
 *  extension APIs at all, and the content script has to make the call on its
 *  behalf. No target language is carried: the content script reads the roaming
 *  settings (which the iframe also cannot) and fills it in.
 */
export interface VideoDataUiBridgeSearchOnlineSubtitlesMessage extends MessageWithId {
    readonly command: 'searchOnlineSubtitles';
    readonly query: string;
    readonly seasonNumber?: number;
    readonly episodeNumber?: number;
}

/** SV-44: download one search result, by the same route and for the same
 *  reason. The API key never leaves the background. */
export interface VideoDataUiBridgeDownloadOnlineSubtitleMessage extends MessageWithId {
    readonly command: 'downloadOnlineSubtitle';
    readonly fileId: number;
    readonly fileName: string;
}
