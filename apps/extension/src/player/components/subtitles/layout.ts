import React from 'react';
import { makeStyles } from '@mui/styles';
import type { Theme } from '@mui/material';
import { PostMineAction, SubtitleModel, AutoPauseContext, CardTextFieldValues } from '@/lib';
import { AsbplayerSettings } from '@/lib/settings';
import { SubtitleCollection } from '@/lib/subtitle-collection';
import { SubtitleAnnotations } from '@/lib/subtitle-annotations';
import { KeyBinder } from '@/lib/key-binder';
import Clock from '../../services/clock';
import ChromeExtension from '../../services/chrome-extension';
import { WebSocketClient } from '@/lib/web-socket-client';
import type { DisplaySubtitleModel } from './rows';

interface StylesProps {
    resizable: boolean;
    appBarHidden: boolean;
    appBarHeight: number;
}

export const useSubtitlePlayerStyles = makeStyles<Theme, StylesProps, string>((theme) => ({
    container: {
        height: ({ appBarHidden, appBarHeight }) => (appBarHidden ? '100%' : `calc(100vh - ${appBarHeight}px)`),
        position: 'relative',
        overflow: 'hidden',
        backgroundColor: theme.palette.background.default,
        width: ({ resizable }) => (resizable ? 'auto' : '100%'),
        '&:focus': {
            outline: 'none',
        },
    },
    noSubtitles: {
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'center',
        alignItems: 'center',
        padding: 15,
        textAlign: 'center',
    },
}));

export interface SubtitlePlayerProps {
    clock: Clock;
    extension: ChromeExtension;
    onSeek: (progress: number, shouldPlay: boolean) => void;
    onCopy: (
        subtitle: SubtitleModel,
        surroundingSubtitles: SubtitleModel[],
        postMineAction: PostMineAction,
        forceUseGivenSubtitle?: boolean,
        cardTextFieldValues?: CardTextFieldValues
    ) => void;
    onOffsetChange: (offset: number) => void;
    onToggleSubtitleTrack: (track: number) => void;
    onSubtitlesHighlighted: (subtitles: SubtitleModel[]) => void;
    onMouseOver: (e: React.MouseEvent) => void;
    onMouseOut: (e: React.MouseEvent) => void;
    onResizeStart?: () => void;
    onResizeEnd?: (width: number) => void;
    autoPauseContext: AutoPauseContext;
    subtitles?: DisplaySubtitleModel[];
    subtitleCollection: SubtitleAnnotations | SubtitleCollection<DisplaySubtitleModel>;
    length: number;
    mediaDurationMs?: number;
    jumpToSubtitle?: SubtitleModel;
    onJumpToSubtitleHandled?: () => void;
    compressed: boolean;
    resizable: boolean;
    showCopyButton: boolean;
    loading: boolean;
    drawerOpen: boolean;
    appBarHidden: boolean;
    displayHelp?: string;
    disableKeyEvents: boolean;
    disableMiningBinds: boolean;
    lastJumpToTopTimestamp: number;
    hidden: boolean;
    disabledSubtitleTracks: { [track: number]: boolean };
    settings: AsbplayerSettings;
    keyBinder: KeyBinder;
    maxResizeWidth: number;
    initialWidth?: number;
    webSocketClient?: WebSocketClient;
}
