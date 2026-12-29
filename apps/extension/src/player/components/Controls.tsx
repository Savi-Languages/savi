import React, { useCallback, useEffect, useState, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useTheme } from '@mui/material/styles';
import BlurOnIcon from '@mui/icons-material/BlurOn';
import BlurOffIcon from '@mui/icons-material/BlurOff';
import Fade from '@mui/material/Fade';
import Grid from '@mui/material/Grid';
import IconButton from '@mui/material/IconButton';
import OpenInNewIcon from '@mui/icons-material/OpenInNew';
import PauseIcon from '@mui/icons-material/Pause';
import PlayArrowIcon from '@mui/icons-material/PlayArrow';
import QueueMusicIcon from '@mui/icons-material/QueueMusic';
import TuneIcon from '@mui/icons-material/Tune';
import SubtitlesIcon from '@mui/icons-material/Subtitles';
import VerticalAlignTopIcon from '@mui/icons-material/VerticalAlignTop';
import VerticalAlignBottomIcon from '@mui/icons-material/VerticalAlignBottom';
import VideocamIcon from '@mui/icons-material/Videocam';
import { PlayMode, VideoTabModel } from '@/lib';
import Tooltip from '@/ui/components/Tooltip';
import useMediaQuery from '@mui/material/useMediaQuery';
import { isMobile } from 'react-device-detect';
import SubtitleOffsetInput from '@/ui/components/SubtitleOffsetInput';
import PlaybackRateInput from '@/ui/components/PlaybackRateInput';
import PlayModeSelector from '@/ui/components/PlayModeSelector';
import TimeDisplay from '@/ui/components/TimeDisplay';
import { AudioTrackSelector, ResponsiveButtonGroup, TabSelector, useControlMenu } from './controls/menus';
import { ProgressBar } from './controls/ProgressBar';
import { useControlStyles } from './controls/styles';
import { TopControls } from './controls/TopControls';
import { VolumeControl } from './controls/VolumeControl';
import type { ControlsProps, Point } from './controls/types';

export type { Point } from './controls/types';

export default function Controls(props: ControlsProps) {
    const {
        clock,
        length,
        offsetEnabled,
        displayLength,
        offset,
        playbackRate,
        playbackRateEnabled,
        onAudioTrackSelected,
        onSeek,
        onSeekPreview,
        mousePositionRef,
        onShow,
        onPause,
        onPlay,
        onTabSelected,
        onOffsetChange,
        onPlaybackRateChange,
        onVolumeChange,
        disableKeyEvents,
        playbackPreferences,
        volumeEnabled,
        playModes,
        playModeEnabled,
        onPlayMode,
        subtitlesEnabled,
        subtitlesToggle,
        onSubtitlesToggle,
        audioTracks,
        selectedAudioTrack,
        tabs,
        selectedTab,
        popOutEnabled,
        popOut,
        onPopOutToggle,
        showOnMouseMovement,
        subtitleAlignment,
        subtitleAlignmentEnabled,
        onSubtitleAlignment,
        hideToolbar,
        blurOverlayEnabled,
        onBlurOverlayToggle,
        videoWidth,
        videoHeight,
        previewEnabled,
    } = props;
    const classes = useControlStyles();
    const { t } = useTranslation();
    const [show, setShow] = useState<boolean>(true);
    const audioTrackSelector = useControlMenu();
    const tabSelector = useControlMenu();
    const playModeSelector = useControlMenu();
    const [showVolumeBar, setShowVolumeBar] = useState<boolean>(false);
    const [volume, setVolume] = useState<number>(100);
    const [lastCommittedVolume, setLastCommittedVolume] = useState<number>(100);
    const theme = useTheme();
    const isReallySmallScreen = useMediaQuery(theme.breakpoints.down(380));
    const lastMousePositionRef = useRef<Point | undefined>(undefined);
    const lastShowTimestampRef = useRef<number>(Date.now());
    const lastNumberInputChangeTimestampRef = useRef<number>(Date.now());
    const lastShowRef = useRef<boolean>(true);
    const forceShowRef = useRef<boolean>(false);
    const offsetInputRef = useRef<HTMLInputElement>(undefined);
    const playbackRateInputRef = useRef<HTMLInputElement>(undefined);
    const containerRef = useRef<HTMLDivElement>(null);
    const [, updateState] = useState<any>();
    const forceUpdate = useCallback(() => updateState({}), []);

    const handleSeek = useCallback(
        (progress: number) => {
            onSeek(progress);
        },
        [onSeek]
    );

    function handleMouseOver() {
        forceShowRef.current = true;
    }

    function handleMouseOut() {
        forceShowRef.current = false;
    }

    useEffect(() => {
        const savedVolume = Number(playbackPreferences.volume);
        setVolume(savedVolume);
        onVolumeChange?.(savedVolume / 100);

        if (savedVolume > 0) {
            setLastCommittedVolume(savedVolume);
        }
    }, [playbackPreferences, onVolumeChange]);

    const [playing, setPlaying] = useState<boolean>(clock.running);
    useEffect(() => {
        clock.onEvent('start', () => setPlaying(true));
        setPlaying(clock.running);
    }, [clock]);
    useEffect(() => {
        clock.onEvent('stop', () => setPlaying(false));
        setPlaying(clock.running);
    }, [clock]);

    useEffect(() => {
        const interval = setInterval(() => {
            let currentShow: boolean;

            if (showOnMouseMovement) {
                currentShow =
                    Date.now() - lastShowTimestampRef.current < 2000 ||
                    (mousePositionRef.current !== undefined &&
                        lastMousePositionRef.current !== undefined &&
                        Math.pow(mousePositionRef.current.x - lastMousePositionRef.current.x, 2) +
                            Math.pow(mousePositionRef.current.y - lastMousePositionRef.current.y, 2) >
                            100);
            } else {
                currentShow =
                    mousePositionRef.current !== undefined &&
                    ((containerRef.current !== null &&
                        mousePositionRef.current.y > containerRef.current.offsetTop - 20) ||
                        mousePositionRef.current.y < 70);
            }

            currentShow =
                currentShow ||
                forceShowRef.current ||
                offsetInputRef.current === document.activeElement ||
                playbackRateInputRef.current === document.activeElement ||
                (!playing && isMobile) ||
                Date.now() - lastNumberInputChangeTimestampRef.current < 2000;

            if (currentShow && !lastShowRef.current) {
                lastShowTimestampRef.current = Date.now();
                setShow(currentShow);
            } else if (!currentShow && lastShowRef.current) {
                setShow(currentShow);
            }

            lastShowRef.current = currentShow;
            lastMousePositionRef.current = { x: mousePositionRef.current?.x ?? 0, y: mousePositionRef.current?.y ?? 0 };
        }, 100);
        return () => clearInterval(interval);
    }, [mousePositionRef, showOnMouseMovement, playing]);

    useEffect(() => onShow?.(show), [onShow, show]);

    const handleOffsetChange = useCallback(
        (offset: number) => {
            lastNumberInputChangeTimestampRef.current = Date.now();
            onOffsetChange(offset);
        },
        [onOffsetChange]
    );

    const handlePlaybackRateChange = useCallback(
        (playbackRate: number) => {
            lastNumberInputChangeTimestampRef.current = Date.now();
            onPlaybackRateChange(playbackRate);
        },
        [onPlaybackRateChange]
    );

    useEffect(() => {
        clock.onEvent('settime', () => forceUpdate());
    }, [clock, forceUpdate]);

    useEffect(() => {
        if (!show || !playing) {
            return;
        }

        const interval = setInterval(() => forceUpdate(), 100);
        return () => clearInterval(interval);
    }, [show, playing, forceUpdate]);

    const handleAudioTrackSelected = useCallback(
        (id: string) => {
            onAudioTrackSelected(id);
            audioTrackSelector.closeMenu();
        },
        [onAudioTrackSelected, audioTrackSelector.closeMenu]
    );

    const handleTabSelected = useCallback(
        (tab: VideoTabModel) => {
            onTabSelected?.(tab);
            tabSelector.closeMenu();
        },
        [onTabSelected, tabSelector.closeMenu]
    );

    const handlePlayModeSelected = useCallback(
        (playMode: PlayMode) => {
            onPlayMode?.(playMode);
        },
        [onPlayMode]
    );

    const handleVolumeMouseOut = useCallback(() => setShowVolumeBar(false), []);
    const handleVolumeMouseOver = useCallback(() => setShowVolumeBar(true), []);

    const handleVolumeChange = useCallback(
        (_: Event, value: number | number[]) => {
            if (typeof value !== 'number') {
                return;
            }

            setVolume(value);
            onVolumeChange?.(value / 100);
        },
        [onVolumeChange]
    );

    const handleVolumeChangeCommitted = useCallback(
        (_: Event | React.SyntheticEvent, value: number | number[]) => {
            if (typeof value !== 'number') {
                return;
            }

            if (value > 0) {
                setLastCommittedVolume(value);
            }

            playbackPreferences.volume = value;
        },
        [playbackPreferences]
    );

    const handleVolumeToggle = useCallback(() => {
        setVolume((volume) => {
            const newVolume = volume > 0 ? 0 : lastCommittedVolume;
            onVolumeChange?.(newVolume / 100);
            return newVolume;
        });
    }, [onVolumeChange, lastCommittedVolume]);

    const handleSubtitleAlignment = useCallback(() => {
        if (!subtitleAlignmentEnabled || subtitleAlignment === undefined || onSubtitleAlignment === undefined) {
            return;
        }

        const newAlignment = subtitleAlignment === 'top' ? 'bottom' : 'top';
        onSubtitleAlignment(newAlignment);
    }, [subtitleAlignment, subtitleAlignmentEnabled, onSubtitleAlignment]);

    const progress = clock.progress(length);

    return (
        <React.Fragment>
            <TopControls
                controls={props}
                show={show}
                classes={classes}
                onMouseOver={handleMouseOver}
                onMouseOut={handleMouseOut}
            />
            <div
                ref={containerRef}
                className={classes.container}
                onMouseOver={handleMouseOver}
                onMouseOut={handleMouseOut}
            >
                <Fade in={show} timeout={200}>
                    <div className={classes.subContainer}>
                        <ProgressBar
                            onSeekPreview={onSeekPreview}
                            onSeek={handleSeek}
                            value={progress * 100}
                            videoHeight={videoHeight}
                            videoWidth={videoWidth}
                            previewEnabled={previewEnabled}
                        />
                        {!hideToolbar && (
                            <Grid container className={classes.gridContainer} direction="row" wrap="nowrap">
                                <Grid item>
                                    <IconButton color="inherit" onClick={() => (playing ? onPause() : onPlay())}>
                                        {playing ? (
                                            <PauseIcon className={classes.button} />
                                        ) : (
                                            <PlayArrowIcon className={classes.button} />
                                        )}
                                    </IconButton>
                                </Grid>
                                {volumeEnabled && (
                                    <VolumeControl
                                        classes={classes}
                                        showVolumeBar={showVolumeBar}
                                        volume={volume}
                                        onMouseOver={handleVolumeMouseOver}
                                        onMouseOut={handleVolumeMouseOut}
                                        onToggle={handleVolumeToggle}
                                        onChange={handleVolumeChange}
                                        onChangeCommitted={handleVolumeChangeCommitted}
                                    />
                                )}
                                {Number.isFinite(length) && (
                                    <Grid item style={{ marginLeft: 10 }}>
                                        <TimeDisplay
                                            currentMilliseconds={progress * length}
                                            totalMilliseconds={displayLength || length}
                                        />
                                    </Grid>
                                )}
                                {offsetEnabled && !showVolumeBar && !isReallySmallScreen && (
                                    <Tooltip title={t('controls.subtitleOffset')!}>
                                        <Grid item style={{ marginLeft: 10 }}>
                                            <SubtitleOffsetInput
                                                inputRef={offsetInputRef}
                                                offset={offset}
                                                onOffset={handleOffsetChange}
                                                disableKeyEvents={disableKeyEvents}
                                            />
                                        </Grid>
                                    </Tooltip>
                                )}
                                {playbackRateEnabled && !showVolumeBar && !isReallySmallScreen && (
                                    <Grid item style={{ marginLeft: 10 }}>
                                        <Tooltip title={t('controls.playbackRate')!}>
                                            <PlaybackRateInput
                                                inputRef={playbackRateInputRef}
                                                playbackRate={playbackRate}
                                                onPlaybackRate={handlePlaybackRateChange}
                                            />
                                        </Tooltip>
                                    </Grid>
                                )}
                                <Grid item style={{ flexGrow: 1 }}></Grid>
                                <ResponsiveButtonGroup>
                                    {subtitleAlignmentEnabled && subtitleAlignment !== undefined && (
                                        <Tooltip title={t('controls.subtitleAlignment')!}>
                                            <IconButton color="inherit" onClick={handleSubtitleAlignment}>
                                                {subtitleAlignment === 'top' ? (
                                                    <VerticalAlignTopIcon />
                                                ) : (
                                                    <VerticalAlignBottomIcon />
                                                )}
                                            </IconButton>
                                        </Tooltip>
                                    )}
                                    {subtitlesToggle && (
                                        <Tooltip title={t('controls.toggleSubtitles')!}>
                                            <IconButton color="inherit" onClick={onSubtitlesToggle}>
                                                <SubtitlesIcon
                                                    className={
                                                        subtitlesEnabled ? classes.button : classes.inactiveButton
                                                    }
                                                />
                                            </IconButton>
                                        </Tooltip>
                                    )}
                                    {audioTracks && audioTracks.length > 1 && (
                                        <Tooltip title={t('controls.selectAudioTrack')!}>
                                            <IconButton color="inherit" onClick={audioTrackSelector.openMenu}>
                                                <QueueMusicIcon className={classes.button} />
                                            </IconButton>
                                        </Tooltip>
                                    )}
                                    {tabs && tabs.length > 0 && (
                                        <Tooltip title={t('controls.selectVideoElement')!}>
                                            <IconButton color="inherit" onClick={tabSelector.openMenu}>
                                                <VideocamIcon
                                                    className={selectedTab ? classes.button : classes.inactiveButton}
                                                />
                                            </IconButton>
                                        </Tooltip>
                                    )}
                                    {playModeEnabled && (
                                        <Tooltip title={t('controls.playbackMode')!}>
                                            <IconButton color="inherit" onClick={playModeSelector.openMenu}>
                                                <TuneIcon
                                                    className={
                                                        playModeEnabled ? classes.button : classes.inactiveButton
                                                    }
                                                />
                                            </IconButton>
                                        </Tooltip>
                                    )}
                                    {popOutEnabled && (
                                        <Tooltip title={popOut ? t('controls.popIn')! : t('controls.popOut')!}>
                                            <IconButton color="inherit" onClick={onPopOutToggle}>
                                                <OpenInNewIcon
                                                    className={classes.button}
                                                    style={popOut ? { transform: 'rotateX(180deg)' } : {}}
                                                />
                                            </IconButton>
                                        </Tooltip>
                                    )}
                                    {onBlurOverlayToggle && (
                                        <Tooltip
                                            title={
                                                blurOverlayEnabled
                                                    ? t('controls.hideBlurOverlay')
                                                    : t('controls.showBlurOverlay')
                                            }
                                        >
                                            <IconButton color="inherit" onClick={onBlurOverlayToggle}>
                                                {blurOverlayEnabled ? (
                                                    <BlurOnIcon className={classes.button} />
                                                ) : (
                                                    <BlurOffIcon className={classes.inactiveButton} />
                                                )}
                                            </IconButton>
                                        </Tooltip>
                                    )}
                                </ResponsiveButtonGroup>
                            </Grid>
                        )}
                    </div>
                </Fade>
                <TabSelector
                    open={tabSelector.anchorEl !== undefined && show}
                    anchorEl={tabSelector.anchorEl}
                    tabs={tabs}
                    selectedTab={selectedTab}
                    onClose={tabSelector.closeMenu}
                    onTabSelected={handleTabSelected}
                />
                <AudioTrackSelector
                    open={audioTrackSelector.anchorEl !== undefined && show}
                    anchorEl={audioTrackSelector.anchorEl}
                    audioTracks={audioTracks}
                    selectedAudioTrack={selectedAudioTrack}
                    onClose={audioTrackSelector.closeMenu}
                    onAudioTrackSelected={handleAudioTrackSelected}
                />
                <PlayModeSelector
                    open={playModeSelector.anchorEl !== undefined && show}
                    anchorEl={playModeSelector.anchorEl}
                    selectedPlayModes={playModes || new Set()}
                    onClose={playModeSelector.closeMenu}
                    onPlayMode={handlePlayModeSelected}
                />
            </div>
        </React.Fragment>
    );
}
