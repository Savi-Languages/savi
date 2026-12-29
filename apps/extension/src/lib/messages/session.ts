import { RectModel, SubtitleTrack, VideoTabModel } from '../model';
import type { SidePanelLocation } from './extension';

export interface Message {
    readonly command: string;
}

export interface MessageWithId extends Message {
    readonly messageId: string;
}

export interface AsbplayerInstance {
    id: string;
    tabId?: number;
    sidePanel: boolean;
    timestamp: number;
    videoPlayer: boolean;
    loadedSubtitles: boolean;
    subtitleTracks?: SubtitleTrack[];
    syncedVideoElement?: VideoTabModel;
}

export interface AsbplayerHeartbeatMessage extends Message {
    readonly command: 'heartbeat';
    readonly id: string;
    readonly receivedTabs?: VideoTabModel[];
    readonly videoPlayer: boolean;
    readonly sidePanel?: boolean;
    readonly sidePanelAppRequestedLocation?: SidePanelLocation;
    readonly loadedSubtitles?: boolean;
    readonly subtitleTracks?: SubtitleTrack[];
    readonly syncedVideoElement?: VideoTabModel;
}

export interface AckTabsMessage extends Message {
    readonly command: 'ackTabs';
    readonly id: string;
    readonly receivedTabs: VideoTabModel[];
    readonly videoPlayer: boolean;
    readonly sidePanel?: boolean;
    readonly sidePanelAppRequestedLocation?: SidePanelLocation;
    readonly loadedSubtitles?: boolean;
    readonly subtitleTracks?: SubtitleTrack[];
    readonly syncedVideoElement?: VideoTabModel;
}

export interface TabsMessage extends Message {
    readonly command: 'tabs';
    readonly tabs: VideoTabModel[];
    readonly asbplayers: AsbplayerInstance[];
    readonly ackRequested: boolean;
}

export interface VideoHeartbeatMessage extends Message {
    readonly command: 'heartbeat';
    readonly subscribed: boolean;
    readonly synced: boolean;
    readonly syncedTimestamp?: number;
    readonly loadedSubtitles: boolean;
    readonly subtitleTracks?: SubtitleTrack[];
}

export interface VideoDisappearedMessage extends Message {
    readonly command: 'video-disappeared';
}

export interface HttpPostMessage extends MessageWithId {
    readonly command: 'http-post';
    readonly messageId: string;
    readonly url: string;
    readonly body: any;
}

export interface EncodeMp3Message extends MessageWithId {
    readonly command: 'encode-mp3';
    readonly messageId: string;
    readonly base64: string;
    readonly extension: string;
}

export interface EncodeMp3InServiceWorkerMessage extends Message {
    readonly command: 'encode-mp3';
    readonly base64: string;
    readonly extension: string;
}

export interface SettingsUpdatedMessage extends Message {
    readonly command: 'settings-updated';
}

export interface ImageCaptureParams {
    readonly maxWidth: number;
    readonly maxHeight: number;
    readonly rect: RectModel;
    readonly frameId?: string;
}
