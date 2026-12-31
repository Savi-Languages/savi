import React from 'react';
import { MutableRefObject } from 'react';
import { makeStyles } from '@mui/styles';
import type { Theme } from '@mui/material';
import { CardModel, IndexedSubtitleModel, PlayMode, PostMineAction, SubtitleModel, VideoTabModel } from '@/lib';
import { AsbplayerSettings, SettingsProvider } from '@/lib/settings';
import { DictionaryProvider } from '@/lib/dictionary-db';
import { SubtitleReader } from '@/lib/subtitle-reader';
import { KeyBinder } from '@/lib/key-binder';
import Clock from '../../services/clock';
import MediaAdapter from '../../services/media-adapter';
import { MediaElement } from '../../services/media-adapter';
import { DisplaySubtitleModel } from '../SubtitlePlayer';
import VideoChannel from '../../services/video-channel';
import ChromeExtension from '../../services/chrome-extension';
import PlaybackPreferences from '../../services/playback-preferences';
import { MiningContext } from '../../services/mining-context';
import { WebSocketClient } from '@/lib/web-socket-client';

export const minVideoPlayerWidth = 300;
export const subtitleCollectionOptions = { returnLastShown: true, returnNextToShow: true, showingCheckRadiusMs: 150 };

interface StylesProps {
    appBarHidden: boolean;
    appBarHeight: number;
}

export const useStyles = makeStyles<Theme, StylesProps>(() => ({
    root: ({ appBarHidden, appBarHeight }) => ({
        height: appBarHidden ? '100vh' : `calc(100vh - ${appBarHeight}px)`,
        position: 'relative',
        overflowX: 'hidden',
    }),
    container: {
        width: '100%',
        height: '100%',
    },
    videoFrame: {
        width: '100%',
        height: '100%',
        border: 0,
        display: 'block',
    },
}));

export function trackLength(
    video: MediaElement | undefined,
    subtitles: SubtitleModel[] | undefined,
    useOffset?: boolean
): number {
    let subtitlesLength;
    if (subtitles && subtitles.length > 0) {
        if (useOffset) {
            subtitlesLength = subtitles[subtitles.length - 1].end;
        } else {
            subtitlesLength = subtitles[subtitles.length - 1].originalEnd;
        }
    } else {
        subtitlesLength = 0;
    }

    const videoLength = video && video.duration ? 1000 * video.duration : 0;
    return Math.max(videoLength, subtitlesLength);
}

export function subtitlesForPlayer<T extends IndexedSubtitleModel>(subtitles: T[]): T[] {
    return subtitles.map((subtitle) => ({ ...subtitle }));
}

export function pause(clock: Clock, mediaAdapter: MediaAdapter, forwardToMedia: boolean) {
    clock.stop();

    if (forwardToMedia) {
        mediaAdapter.pause();
    }
}

export interface MediaSources {
    subtitleFiles: File[];
    flattenSubtitleFiles?: boolean;
    videoFile?: File;
    videoFileUrl?: string;
}

export interface PlayerProps {
    sources?: MediaSources;
    subtitles: DisplaySubtitleModel[];
    disabledSubtitleTracks: Record<number, boolean>;
    toggleSubtitleTrackInList: (track: number) => void;
    mediaId?: string;
    subtitleReader: SubtitleReader;
    dictionaryProvider: DictionaryProvider;
    settingsProvider: SettingsProvider;
    settings: AsbplayerSettings;
    playbackPreferences: PlaybackPreferences;
    keyBinder: KeyBinder;
    extension: ChromeExtension;
    videoFrameRef?: MutableRefObject<HTMLIFrameElement | null>;
    videoChannelRef?: MutableRefObject<VideoChannel | null>;
    drawerOpen: boolean;
    appBarHidden: boolean;
    showCopyButton: boolean;
    videoFullscreen: boolean;
    hideSubtitlePlayer: boolean;
    videoPopOut: boolean;
    tab?: VideoTabModel;
    availableTabs: VideoTabModel[];
    miningContext: MiningContext;
    origin: string;
    statisticsOverlay?: React.ReactNode;
    onError: (error: any) => void;
    onUnloadVideo: (url: string) => void;
    onCopy: (card: CardModel, postMineAction: PostMineAction | undefined, id: string | undefined) => void;
    onLoaded: (file: File[]) => void;
    onTabSelected: (tab: VideoTabModel) => void;
    onAnkiDialogRequest: () => void;
    onAnkiDialogRewind: () => void;
    onAppBarToggle: () => void;
    onHideSubtitlePlayer: () => void;
    onVideoPopOut: () => void;
    onPlayModeChangedViaBind: (playModes: Set<PlayMode>, targetMode: PlayMode) => void;
    onSubtitles: React.Dispatch<React.SetStateAction<DisplaySubtitleModel[] | undefined>>;
    onLoadFiles?: () => void;
    disableKeyEvents: boolean;
    jumpToSubtitle?: SubtitleModel;
    onJumpToSubtitleHandled?: () => void;
    rewindSubtitle?: SubtitleModel;
    hideControls?: boolean;
    forceCompressedMode?: boolean;
    webSocketClient?: WebSocketClient;
}
