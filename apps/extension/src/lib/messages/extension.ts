import type { AsbplayerSettings, PageSettings, SettingsFormPageConfig } from '../settings/settings';
import type { GlobalState } from '../global-state';
import { BrowserFeatures } from '../model';
import { AsbPlayerToVideoCommandV2 } from '../command';
import type { Message, ImageCaptureParams, MessageWithId } from './session';

export interface CropAndResizeMessage extends Message, ImageCaptureParams {
    readonly command: 'crop-and-resize';
    readonly dataUrl: string;
}

export interface StartRecordingAudioWithTimeoutMessage extends Message {
    readonly command: 'start-recording-audio-with-timeout';
    readonly timeout: number;
    readonly streamId: string;
    readonly requestId: string;
    readonly encodeAsMp3: boolean;
}

export interface StartRecordingAudioWithTimeoutViaCaptureStreamMessage extends Message {
    readonly command: 'start-recording-audio-with-timeout';
    readonly timeout: number;
    readonly requestId: string;
    readonly encodeAsMp3: boolean;
}

export interface StartRecordingAudioMessage extends Message {
    readonly command: 'start-recording-audio';
    readonly streamId: string;
    readonly requestId: string;
}

export interface StartRecordingAudioViaCaptureStreamMessage extends Message {
    readonly command: 'start-recording-audio';
    readonly requestId: string;
}

export interface StopRecordingAudioMessage extends Message {
    readonly command: 'stop-recording-audio';
    readonly encodeAsMp3: boolean;
}

export enum StartRecordingErrorCode {
    noActiveTabPermission = 1,
    drmProtected = 2,
    other = 3,
}

export interface StartRecordingResponse {
    started: boolean;
    error?: {
        code: StartRecordingErrorCode;
        message: string;
    };
}

export enum StopRecordingErrorCode {
    timedAudioRecordingInProgress = 1,
    other = 2,
}

export interface StopRecordingResponse {
    stopped: boolean;
    error?: {
        code: StopRecordingErrorCode;
        message: string;
    };
}

export interface BackgroundPageReadyMessage extends Message {
    readonly command: 'background-page-ready';
}

export interface AudioBase64Message extends Message {
    readonly command: 'audio-base64';
    readonly base64: string;
    readonly requestId: string;
}

export interface EditKeyboardShortcutsMessage extends Message {
    readonly command: 'edit-keyboard-shortcuts';
}

export interface OpenAsbplayerSettingsMessage extends Message {
    readonly command: 'open-asbplayer-settings';
    readonly tutorial?: boolean;
    readonly scrollToId?: string;
}

export interface ExtensionVersionMessage extends Message {
    readonly command: 'version';
    version: string;
    extensionCommands?: { [key: string]: string | undefined };
    pageConfig?: { [K in keyof PageSettings]: SettingsFormPageConfig };
    browserFeatures?: BrowserFeatures;
}

export interface AlertMessage extends Message {
    readonly command: 'alert';
    readonly severity: string;
    readonly message: string;
}

export interface VideoSelectModeConfirmMessage extends Message {
    readonly command: 'confirm';
    readonly selectedVideoElementSrc: string;
}

export interface VideoSelectModeCancelMessage extends Message {
    readonly command: 'cancel';
}

export interface CaptureVisibleTabMessage extends Message {
    readonly command: 'capture-visible-tab';
}

export interface CopyToClipboardMessage extends Message {
    readonly command: 'copy-to-clipboard';
    readonly dataUrl: string;
}

export interface LoadSubtitlesMessage extends Message {
    readonly command: 'load-subtitles';
    readonly fromAsbplayerId?: string;
}

export interface RequestActiveTabPermissionMessage extends Message {
    readonly command: 'request-active-tab-permission';
}

export interface RequestingActiveTabPermsisionMessage extends Message {
    readonly command: 'requesting-active-tab-permission';
    readonly requesting: boolean;
}

export interface GrantedActiveTabPermissionMessage extends Message {
    readonly command: 'granted-active-tab-permission';
}

export type SidePanelLocation = 'mining-history' | 'statistics';

export interface ToggleSidePanelMessage extends Message {
    readonly command: 'toggle-side-panel';
    readonly location?: SidePanelLocation;
}

export interface OpenSidePanelLocationMessage extends Message {
    readonly command: 'open-side-panel-location';
    readonly location: SidePanelLocation;
}

export interface OpenStatisticsMessage extends Message {
    readonly command: 'open-statistics';
}

export interface CloseSidePanelMessage extends Message {
    readonly command: 'close-side-panel';
}

export interface GetSettingsMessage extends MessageWithId {
    readonly command: 'get-settings';
    readonly keysAndDefaults: Partial<AsbplayerSettings>;
}

export interface SetSettingsMessage extends MessageWithId {
    readonly command: 'set-settings';
    readonly settings: Partial<AsbplayerSettings>;
}

export interface GetActiveProfileMessage extends MessageWithId {
    readonly command: 'get-active-profile';
}

export interface SetActiveProfileMessage extends MessageWithId {
    readonly command: 'set-active-profile';
    readonly name: string | undefined;
}

export interface GetProfilesMessage extends MessageWithId {
    readonly command: 'get-profiles';
}

export interface AddProfileMessage extends MessageWithId {
    readonly command: 'add-profile';
    readonly name: string;
}

export interface RemoveProfileMessage extends MessageWithId {
    readonly command: 'remove-profile';
    readonly name: string;
}

export interface GetGlobalStateMessage extends MessageWithId {
    readonly command: 'get-global-state';
    readonly keys?: (keyof GlobalState)[];
}

export interface SetGlobalStateMessage extends MessageWithId {
    readonly command: 'set-global-state';
    readonly state: Partial<GlobalState>;
}

export interface ForwardCommandMessage extends Message {
    readonly command: 'forward-command';
    readonly commandToForward: AsbPlayerToVideoCommandV2<Message>;
}

export interface UpdateStateMessage extends Message {
    readonly command: 'updateState';
    readonly state: any;
}

export interface AckMessage extends MessageWithId {
    readonly command: 'ack-message';
}
