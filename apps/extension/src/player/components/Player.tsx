import React from 'react';
import { VideoSubtitleSplitBehavior } from '@/lib/settings';
import Controls from './Controls';
import Grid from '@mui/material/Grid';
import SubtitlePlayer from './SubtitlePlayer';
import { minSubtitlePlayerWidth } from './SubtitlePlayer';
import { useWindowSize } from '../hooks/use-window-size';
import { resolveVideoSubtitleSplitLayout, useVideoAspectRatio } from './video-subtitle-split';
import { type PlayerProps, minVideoPlayerWidth, trackLength } from './playback/model';
import { usePlaybackTimeline } from './playback/usePlaybackTimeline';
import { useMediaBindings } from './playback/useMediaBindings';
import { usePlaybackControls } from './playback/usePlaybackControls';
import { usePlayerShortcuts } from './playback/usePlayerShortcuts';
export { type MediaSources } from './playback/model';

const Player = React.memo(function Player(props: PlayerProps) {
    const {
        subtitles,
        settings,
        playbackPreferences,
        keyBinder,
        extension,
        videoFrameRef,
        drawerOpen,
        appBarHidden,
        showCopyButton,
        hideSubtitlePlayer,
        videoPopOut,
        tab,
        availableTabs,
        origin,
        statisticsOverlay,
        onUnloadVideo,
        onTabSelected,
        disableKeyEvents,
        jumpToSubtitle,
        onJumpToSubtitleHandled,
        hideControls,
        forceCompressedMode,
        webSocketClient,
    } = props;
    const playbackTimeline = usePlaybackTimeline(props);
    const {
        videoFileUrl,
        appBarHeight,
        classes,
        subtitlePlayerResizing,
        channelId,
        mousePositionRef,
        clock,
        calculateLength,
        channel,
        audioTracks,
        selectedAudioTrack,
        offset,
        playbackRate,
        playModeEnabled,
        playModes,
        subtitleCollection,
        loadingSubtitles,
        videoFile,
        lastJumpToTopTimestamp,
        disabledSubtitleTracks,
        handleSubtitlePlayerResizeStart,
        handleSubtitlePlayerResizeEnd,
        autoPauseContext,
    } = playbackTimeline;
    const mediaBindings = useMediaBindings(props, playbackTimeline);
    const { handleMouseOver, handleMouseOut } = mediaBindings;
    const playbackControls = usePlaybackControls(props, playbackTimeline);
    const playerShortcuts = usePlayerShortcuts(props, playbackTimeline, playbackControls);
    const {
        handleMouseMove,
        handlePlaybackRateChange,
        handlePlay,
        handlePause,
        handleSeek,
        handleAudioTrackSelected,
        handleOffsetChange,
        handlePlayMode,
        handleSeekToTimestamp,
        handleCopyFromSubtitlePlayer,
        handleToggleSubtitleTrack,
        handleSubtitlesHighlighted,
    } = playerShortcuts;

    const [windowWidth, windowHeight] = useWindowSize(true);

    const videoInWindow = Boolean(videoFileUrl && !videoPopOut);
    const shouldLoadVideoAspectRatio =
        videoInWindow && settings.videoSubtitleSplitBehavior !== VideoSubtitleSplitBehavior.rememberSplitPosition;
    const videoAspectRatio = useVideoAspectRatio(videoFileUrl, shouldLoadVideoAspectRatio);
    const loaded = videoFileUrl || subtitles;
    const playerHeight = appBarHidden ? windowHeight : Math.max(0, windowHeight - appBarHeight);
    const aspectFitVideoWidth = videoAspectRatio
        ? Math.max(minVideoPlayerWidth, Math.round(playerHeight * videoAspectRatio))
        : undefined;
    const autoSubtitlePlayerInitialWidth =
        videoInWindow && aspectFitVideoWidth !== undefined ? Math.max(0, windowWidth - aspectFitVideoWidth) : undefined;
    const subtitlePlayerInitialWidth = resolveVideoSubtitleSplitLayout({
        behavior: settings.videoSubtitleSplitBehavior,
        persistedWidth: playbackPreferences.subtitlePlayerWidth,
        autoWidth: autoSubtitlePlayerInitialWidth,
    });
    const subtitlePlayerMaxResizeWidth = Math.max(0, windowWidth - minVideoPlayerWidth);
    const notEnoughSpaceForSubtitlePlayer = subtitlePlayerMaxResizeWidth < minSubtitlePlayerWidth;
    const actuallyHideSubtitlePlayer =
        videoInWindow &&
        (hideSubtitlePlayer || !subtitles || subtitles?.length === 0 || notEnoughSpaceForSubtitlePlayer);

    return (
        <div onMouseMove={handleMouseMove} className={classes.root}>
            {!videoInWindow && statisticsOverlay}
            <Grid container direction="row" wrap="nowrap" className={classes.container}>
                {videoInWindow && (
                    <Grid item style={{ flexGrow: 1, minWidth: minVideoPlayerWidth, position: 'relative' }}>
                        {statisticsOverlay}
                        <iframe
                            ref={videoFrameRef}
                            className={classes.videoFrame}
                            style={{
                                pointerEvents: subtitlePlayerResizing ? 'none' : 'auto',
                            }}
                            src={
                                origin +
                                '?video=' +
                                encodeURIComponent(videoFileUrl!) +
                                '&channel=' +
                                channelId +
                                '&popout=false'
                            }
                            title="Savi"
                        />
                    </Grid>
                )}

                <Grid
                    item
                    hidden={actuallyHideSubtitlePlayer}
                    style={{
                        flexGrow: videoInWindow ? 0 : 1,
                        width: 'auto',
                    }}
                >
                    {loaded && !(videoFileUrl && !videoPopOut) && !hideControls && (
                        <Controls
                            mousePositionRef={mousePositionRef}
                            clock={clock}
                            length={calculateLength()}
                            displayLength={trackLength(channel, subtitles, false)}
                            audioTracks={audioTracks}
                            selectedAudioTrack={selectedAudioTrack}
                            tabs={(!videoFileUrl && availableTabs) || undefined}
                            selectedTab={tab}
                            offsetEnabled={true}
                            offset={offset}
                            playbackRate={playbackRate}
                            playbackRateEnabled={!tab || extension.supportsPlaybackRateMessage}
                            onPlaybackRateChange={handlePlaybackRateChange}
                            playModeEnabled={playModeEnabled}
                            playModes={playModes}
                            onPlay={handlePlay}
                            onPause={handlePause}
                            onSeek={handleSeek}
                            onAudioTrackSelected={handleAudioTrackSelected}
                            onTabSelected={onTabSelected}
                            onUnloadVideo={() => videoFileUrl && onUnloadVideo(videoFileUrl)}
                            onOffsetChange={handleOffsetChange}
                            onPlayMode={handlePlayMode}
                            disableKeyEvents={disableKeyEvents}
                            playbackPreferences={playbackPreferences}
                            showOnMouseMovement={true}
                            previewEnabled={false}
                        />
                    )}
                    <SubtitlePlayer
                        subtitles={subtitles}
                        subtitleCollection={subtitleCollection}
                        clock={clock}
                        extension={extension}
                        length={calculateLength()}
                        mediaDurationMs={channel?.duration ? channel.duration * 1000 : undefined}
                        jumpToSubtitle={jumpToSubtitle}
                        onJumpToSubtitleHandled={onJumpToSubtitleHandled}
                        drawerOpen={drawerOpen}
                        appBarHidden={appBarHidden}
                        compressed={videoInWindow || (forceCompressedMode ?? false)}
                        resizable={videoInWindow}
                        showCopyButton={showCopyButton}
                        loading={loadingSubtitles}
                        displayHelp={(videoPopOut && videoFile?.name) || undefined}
                        disableKeyEvents={disableKeyEvents}
                        // On later versions of the extension, VideoPlayer will receive the mining commands instead
                        disableMiningBinds={extension.supportsVideoPlayerMiningCommands && videoFile !== undefined}
                        lastJumpToTopTimestamp={lastJumpToTopTimestamp}
                        hidden={actuallyHideSubtitlePlayer}
                        disabledSubtitleTracks={disabledSubtitleTracks}
                        onSeek={handleSeekToTimestamp}
                        onCopy={handleCopyFromSubtitlePlayer}
                        onMouseOver={handleMouseOver}
                        onMouseOut={handleMouseOut}
                        onOffsetChange={handleOffsetChange}
                        onToggleSubtitleTrack={handleToggleSubtitleTrack}
                        onSubtitlesHighlighted={handleSubtitlesHighlighted}
                        onResizeStart={handleSubtitlePlayerResizeStart}
                        onResizeEnd={handleSubtitlePlayerResizeEnd}
                        maxResizeWidth={subtitlePlayerMaxResizeWidth}
                        autoPauseContext={autoPauseContext}
                        settings={settings}
                        keyBinder={keyBinder}
                        webSocketClient={webSocketClient}
                        initialWidth={subtitlePlayerInitialWidth}
                    />
                </Grid>
            </Grid>
        </div>
    );
});

export default Player;
