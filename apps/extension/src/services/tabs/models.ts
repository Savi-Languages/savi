import { SidePanelLocation, VideoTabModel, SubtitleTrack } from '@/lib';

export interface SlimTab {
    id: number;
    title: string;
    url: string;
    faviconUrl?: string;
}

export interface Asbplayer {
    id: string;
    tab?: SlimTab;
    sidePanel?: boolean;
    sidePanelAppRequestedLocation?: SidePanelLocation;
    timestamp: number;
    receivedTabs?: VideoTabModel[];
    videoPlayer: boolean;
    loadedSubtitles?: boolean;
    subtitleTracks?: SubtitleTrack[];
    syncedVideoElement?: VideoTabModel;
}

export interface VideoElement {
    src: string;
    tab: SlimTab;
    timestamp: number;
    subscribed: boolean;
    synced: boolean;
    syncedTimestamp?: number;
    loadedSubtitles?: boolean;
    subtitleTracks?: SubtitleTrack[];
}
