import type { SubtitleSettings } from '../settings/settings';
import { SubtitleModel, AudioTrackModel, AnkiUiSavedState, PlayMode, IndexedSubtitleModel } from '../model';
import type { Message, MessageWithId } from './session';
import type { RequestSubtitlesResponse } from './bridge';

export interface SubtitleFile {
    base64: string;
    name: string;
}

export interface ToggleVideoSelectMessage extends Message {
    readonly command: 'toggle-video-select';
    readonly fromAsbplayerId?: string;
    readonly subtitleFiles?: SubtitleFile[];
}

export interface ShowAnkiUiAfterRerecordMessage extends Message {
    readonly command: 'show-anki-ui-after-rerecord';
    readonly uiState: AnkiUiSavedState;
}

export interface SerializedSubtitleFile {
    name: string;
    base64: string;
}

export interface LegacyPlayerSyncMessage extends Message {
    readonly command: 'sync';
    readonly subtitles: SerializedSubtitleFile;
}

export interface PlayerSyncMessage extends Message {
    readonly command: 'syncv2';
    readonly subtitles: SerializedSubtitleFile[];
    readonly flatten?: boolean;
}

export interface ExtensionSyncMessage extends Message {
    readonly command: 'sync';
    readonly subtitles: SerializedSubtitleFile[];
    readonly flatten?: boolean;
    readonly withSyncedAsbplayerOnly: boolean;
    readonly withAsbplayerId?: string;
}

export interface OffsetFromVideoMessage extends Message {
    readonly command: 'offset';
    readonly value: number;
}

export interface OffsetToVideoMessage extends Message {
    readonly command: 'offset';
    readonly value: number;
    readonly echo?: boolean;
}

export interface PlaybackRateToVideoMessage extends Message {
    readonly command: 'playbackRate';
    readonly value: number;
}

export interface ToggleSubtitlesMessage extends Message {
    readonly command: 'toggle-subtitles';
}

export interface ToggleSubtitlesInListFromVideoMessage extends Message {
    readonly command: 'toggleSubtitleTrackInList';
    readonly track: number;
}

export interface ReadyStateFromVideoMessage extends Message {
    readonly command: 'readyState';
    readonly value: number;
}

export interface ReadyFromVideoMessage extends Message {
    readonly command: 'ready';
    readonly duration: number;
    readonly currentTime: number;
    readonly paused: boolean;
    readonly audioTracks?: AudioTrackModel[];
    readonly selectedAudioTrack?: string;
    readonly playbackRate: number;
}

export interface ReadyToVideoMessage extends Message {
    readonly command: 'ready';
    readonly duration: number;
    readonly videoFileName?: string;
}

export interface PlayFromVideoMessage extends Message {
    readonly command: 'play';
    readonly echo: boolean;
}

export interface PauseFromVideoMessage extends Message {
    readonly command: 'pause';
    readonly echo: boolean;
}

export interface CurrentTimeFromVideoMessage extends Message {
    readonly command: 'currentTime';
    readonly value: number;
    readonly echo: boolean;
}

export interface CurrentTimeToVideoMessage extends Message {
    readonly command: 'currentTime';
    readonly value: number;
}

export interface PlaybackRateFromVideoMessage extends Message {
    readonly command: 'playbackRate';
    readonly value: number;
    readonly echo: boolean;
}

export interface AudioTrackSelectedFromVideoMessage extends Message {
    readonly command: 'audioTrackSelected';
    readonly id: string;
}

export interface AudioTrackSelectedToVideoMessage extends Message {
    readonly command: 'audioTrackSelected';
    readonly id: string;
}

export interface ToggleSubtitleTrackInListFromVideoMessage extends Message {
    readonly command: 'toggleSubtitleTrackInList';
    readonly track: number;
}

export interface SubtitlesToVideoMessage extends Message {
    readonly command: 'subtitles';
    readonly value: SubtitleModel[];
    readonly name?: string;
    readonly names: string[];
}

export interface SubtitlesUpdatedToVideoMessage extends Message {
    readonly command: 'subtitlesUpdated';
    readonly subtitles: IndexedSubtitleModel[];
}

export interface RequestCurrentSubtitleMessage extends Message {
    readonly command: 'request-current-subtitle';
}

export interface RequestSubtitlesMessage extends Message {
    readonly command: 'request-subtitles';
}

export interface SubtitlesUpdatedFromVideoMessage extends Message {
    readonly command: 'subtitlesUpdated';
    readonly updatedSubtitles: IndexedSubtitleModel[];
}

export interface RequestSubtitlesFromAppMessage extends MessageWithId {
    readonly command: 'request-subtitles';
}

export interface RequestLocalSubtitlesMessage extends MessageWithId {
    readonly command: 'request-local-subtitles';
}

export interface LocalSubtitlesResponseMessage extends MessageWithId {
    readonly command: 'local-subtitles-response';
    readonly response: RequestSubtitlesResponse;
}

export interface SubtitleSettingsToVideoMessage extends Message {
    readonly command: 'subtitleSettings';
    readonly value: SubtitleSettings;
}

export interface PlayModeMessage extends Message {
    readonly command: 'playMode';
    readonly playMode: PlayMode;
}

export interface PlayModesMessage extends Message {
    readonly command: 'playModes';
    readonly playModes: PlayMode[];
}

export interface HideSubtitlePlayerToggleToVideoMessage extends Message {
    readonly command: 'hideSubtitlePlayerToggle';
    readonly value: boolean;
}

export interface AppBarToggleMessageToVideoMessage extends Message {
    readonly command: 'appBarToggle';
    readonly value: boolean;
}

export interface FullscreenToggleMessageToVideoMessage extends Message {
    readonly command: 'fullscreenToggle';
    readonly value: boolean;
}
