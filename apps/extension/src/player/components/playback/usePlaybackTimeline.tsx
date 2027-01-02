import { useEffect, useState, useMemo, useCallback, useRef } from 'react';
import { AudioTrackModel, AutoPauseContext, AutoPausePreference, PlayMode, SubtitleModel } from '@/lib';
import { isTrackSeekable, VideoSubtitleSplitBehavior } from '@/lib/settings';
import { SubtitleCollection } from '@/lib/subtitle-collection';
import { SubtitleAnnotations } from '@/lib/subtitle-annotations';
import { timeDurationDisplay } from '@/lib/util';
import Clock from '../../services/clock';
import { Point } from '../Controls';
import MediaAdapter from '../../services/media-adapter';
import { DisplaySubtitleModel } from '../SubtitlePlayer';
import VideoChannel from '../../services/video-channel';
import PlaybackPreferences from '../../services/playback-preferences';
import { useAppBarHeight } from '@/lib/hooks/use-app-bar-height';
import { type PlayerProps, subtitleCollectionOptions, useStyles, trackLength, pause } from './model';

export function usePlaybackTimeline({
    sources,
    subtitles,
    settings,
    playbackPreferences,
    extension,
    appBarHidden,
    hideSubtitlePlayer,
    tab,
    onSubtitles,
}: PlayerProps) {
    const [playModes, setPlayModes] = useState<Set<PlayMode>>(new Set([PlayMode.normal]));
    const playModesRef = useRef<Set<PlayMode>>(new Set([PlayMode.normal]));
    const pendingAutoRepeatTargetTimestamp = useRef<number | undefined>(undefined);
    const lastSeekDurationRef = useRef<number>(0);
    const resetPendingAutoRepeatTargetTimestamp = useCallback(() => {
        pendingAutoRepeatTargetTimestamp.current = undefined;
    }, []);
    const [subtitlesSentThroughChannel, setSubtitlesSentThroughChannel] = useState<boolean>();
    const subtitlesRef = useRef<DisplaySubtitleModel[]>(undefined);
    subtitlesRef.current = subtitles;
    const settingsRef = useRef(settings);
    settingsRef.current = settings;
    const [subtitleCollection, setSubtitleCollection] = useState<
        SubtitleAnnotations | SubtitleCollection<DisplaySubtitleModel>
    >(SubtitleCollection.empty<DisplaySubtitleModel>());
    const seekableSubtitleCollection = useMemo(() => {
        const collection = new SubtitleCollection(subtitleCollectionOptions);
        collection.setSubtitles(subtitles.filter((s) => isTrackSeekable(settings.seekableTracks, s.track)));
        return collection;
    }, [subtitles, settings.seekableTracks]);
    const subtitleCollectionRef = useRef<SubtitleAnnotations | SubtitleCollection<DisplaySubtitleModel>>(
        subtitleCollection
    );
    subtitleCollectionRef.current = subtitleCollection;

    const subtitleFiles = sources?.subtitleFiles;
    const flattenSubtitleFiles = sources?.flattenSubtitleFiles;
    const videoFile = sources?.videoFile;
    const videoFileUrl = sources?.videoFileUrl;
    const playModeEnabled = subtitles && subtitles.length > 0 && Boolean(videoFileUrl);
    const [subtitlePlayerResizing, setSubtitlePlayerResizing] = useState<boolean>(false);
    const [loadingSubtitles, setLoadingSubtitles] = useState<boolean>(false);
    const [lastJumpToTopTimestamp, setLastJumpToTopTimestamp] = useState<number>(0);
    const [offset, setOffset] = useState<number>(0);
    const [playbackRate, setPlaybackRate] = useState<number>(1);
    const [audioTracks, setAudioTracks] = useState<AudioTrackModel[]>();
    const [selectedAudioTrack, setSelectedAudioTrack] = useState<string>();
    const [channelId, setChannelId] = useState<string>();
    const [channel, setChannel] = useState<VideoChannel>();
    const channelRef = useRef<VideoChannel>(undefined);
    channelRef.current = channel;
    const playbackPreferencesRef = useRef<PlaybackPreferences>(undefined);
    playbackPreferencesRef.current = playbackPreferences;
    const [wasPlayingWhenMiningStarted, setWasPlayingWhenMiningStarted] = useState<boolean>();
    const hideSubtitlePlayerRef = useRef<boolean>(undefined);
    hideSubtitlePlayerRef.current = hideSubtitlePlayer;
    const [disabledSubtitleTracks, setDisabledSubtitleTracks] = useState<{ [track: number]: boolean }>({});
    const mousePositionRef = useRef<Point>({ x: 0, y: 0 });
    const mediaAdapter = useMemo(() => {
        if (videoFileUrl || tab) {
            return new MediaAdapter({ current: channel });
        }

        return new MediaAdapter({ current: undefined });
    }, [channel, videoFileUrl, tab]);
    const clock = useMemo<Clock>(() => new Clock(), []);
    const clockRef = useRef<Clock>(clock);
    clockRef.current = clock;
    const appBarHeight = useAppBarHeight();
    const classes = useStyles({ appBarHidden, appBarHeight });
    const calculateLength = () => trackLength(channelRef.current, subtitlesRef.current);

    useEffect(() => {
        playModesRef.current = playModes;
    }, [playModes]);

    const seek = useCallback(
        async (time: number, clock: Clock, forwardToMedia: boolean, isUserInitiated: boolean = false) => {
            if (isUserInitiated) {
                resetPendingAutoRepeatTargetTimestamp();
            }

            autoPauseContextRef.current?.seekTo(time);
            clock.setTime(time);

            if (forwardToMedia) {
                await mediaAdapter.seek(time / 1000);
            }
        },
        [mediaAdapter, resetPendingAutoRepeatTargetTimestamp]
    );

    const handleSubtitlePlayerResizeStart = useCallback(() => setSubtitlePlayerResizing(true), []);
    const handleSubtitlePlayerResizeEnd = useCallback(
        (width: number) => {
            setSubtitlePlayerResizing(false);

            if (settings.videoSubtitleSplitBehavior === VideoSubtitleSplitBehavior.rememberSplitPosition) {
                playbackPreferences.subtitlePlayerWidth = width;
            }
        },
        [playbackPreferences, settings.videoSubtitleSplitBehavior]
    );

    const handleOnStartedShowingSubtitle = useCallback(
        (subtitle: SubtitleModel) => {
            if (
                !playModes.has(PlayMode.autoPause) ||
                settings.autoPausePreference !== AutoPausePreference.atStart ||
                !isTrackSeekable(settings.seekableTracks, subtitle.track) ||
                videoFileUrl // Let VideoPlayer do the auto-pausing
            ) {
                return;
            }

            pause(clock, mediaAdapter, true);
        },
        [playModes, clock, mediaAdapter, videoFileUrl, settings.autoPausePreference, settings.seekableTracks]
    );

    const handleOnWillStopShowingSubtitle = useCallback(
        async (subtitle: SubtitleModel) => {
            if (!isTrackSeekable(settings.seekableTracks, subtitle.track)) {
                return;
            }

            resetPendingAutoRepeatTargetTimestamp();

            const isAutoPauseAtEndEnabled =
                playModes.has(PlayMode.autoPause) && settings.autoPausePreference === AutoPausePreference.atEnd;
            const isAutoPauseAtStartEnabled =
                playModes.has(PlayMode.autoPause) && settings.autoPausePreference === AutoPausePreference.atStart;
            const isRepeatEnabled = playModes.has(PlayMode.repeat);
            const isCondensedEnabled = playModes.has(PlayMode.condensed);

            if (!isAutoPauseAtEndEnabled && !isRepeatEnabled && !isAutoPauseAtStartEnabled) return;

            if (isAutoPauseAtEndEnabled && !videoFileUrl) {
                pause(clock, mediaAdapter, true);
            }

            if (isRepeatEnabled) {
                const start = autoPauseContextRef.current!.repeatStart(subtitle);
                if (isAutoPauseAtEndEnabled) {
                    pendingAutoRepeatTargetTimestamp.current = start;
                } else {
                    seek(start, clock, true);
                }
                return;
            }

            if (isCondensedEnabled) {
                const slice = subtitleCollection.subtitlesAt(subtitle.end + 1);

                if (slice.nextToShow && slice.nextToShow.length > 0) {
                    const nextSubtitle = slice.nextToShow[0];
                    const timeGap = nextSubtitle.start - subtitle.end;

                    const baseThreshold = lastSeekDurationRef.current || 1000;
                    const safetyBuffer = 500;
                    const seekThreshold = baseThreshold + safetyBuffer;

                    if (timeGap < seekThreshold) {
                        return;
                    }

                    if (isAutoPauseAtEndEnabled) {
                        pendingAutoRepeatTargetTimestamp.current = nextSubtitle.start;
                    } else {
                        const wasPlaying = clock.running;

                        if (wasPlaying) clock.stop();

                        const t0 = Date.now();
                        await seek(nextSubtitle.start, clock, true);
                        lastSeekDurationRef.current = Date.now() - t0;

                        if (wasPlaying) clock.start();
                    }
                }
            }
        },
        [
            playModes,
            clock,
            mediaAdapter,
            videoFileUrl,
            settings.autoPausePreference,
            settings.seekableTracks,
            seek,
            subtitleCollection,
            resetPendingAutoRepeatTargetTimestamp,
        ]
    );

    const autoPauseContext = useMemo(() => {
        const context = new AutoPauseContext();
        context.onStartedShowing = handleOnStartedShowingSubtitle;
        context.onWillStopShowing = handleOnWillStopShowingSubtitle;
        return context;
    }, [handleOnStartedShowingSubtitle, handleOnWillStopShowingSubtitle]);
    const autoPauseContextRef = useRef<AutoPauseContext>(undefined);
    autoPauseContextRef.current = autoPauseContext;

    const updatePlaybackRate = useCallback(
        (playbackRate: number, forwardToMedia: boolean) => {
            if (clock.rate !== playbackRate) {
                clock.rate = playbackRate;
                setPlaybackRate(playbackRate);

                if (forwardToMedia) {
                    mediaAdapter.playbackRate(playbackRate);
                }
            }
        },
        [clock, mediaAdapter]
    );

    const applyOffset = useCallback(
        (offset: number, forwardToVideo: boolean) => {
            setOffset(offset);

            if (!subtitles) {
                return;
            }

            const length = subtitles.length > 0 ? subtitles[subtitles.length - 1].end + offset : 0;

            const newSubtitles = subtitles.map((s, i) => ({
                text: s.text,
                textImage: s.textImage,
                start: s.originalStart + offset,
                originalStart: s.originalStart,
                end: s.originalEnd + offset,
                originalEnd: s.originalEnd,
                displayTime: timeDurationDisplay(s.originalStart + offset, length),
                track: s.track,
                index: i,
                tokenization: s.tokenization,
            }));

            if (forwardToVideo) {
                if (channel !== undefined) {
                    channel.offset(offset);

                    // Older versions of extension don't support the offset message
                    if (tab !== undefined && extension.installed && !extension.supportsOffsetMessage) {
                        channel.subtitles(newSubtitles, subtitleFiles?.map((f) => f.name) ?? ['']);
                    }
                }
            }

            onSubtitles(newSubtitles);
            playbackPreferences.offset = offset;
        },
        [subtitleFiles, subtitles, extension, playbackPreferences, tab, channel, onSubtitles]
    );
    return {
        videoFile,
        setChannelId,
        setChannel,
        clock,
        playbackPreferencesRef,
        setOffset,
        subtitleFiles,
        setLoadingSubtitles,
        flattenSubtitleFiles,
        setSubtitlesSentThroughChannel,
        setPlayModes,
        subtitlesRef,
        setSubtitleCollection,
        subtitleCollectionRef,
        channel,
        clockRef,
        calculateLength,
        videoFileUrl,
        subtitlesSentThroughChannel,
        playModes,
        setAudioTracks,
        setSelectedAudioTrack,
        setPlaybackRate,
        playModesRef,
        pendingAutoRepeatTargetTimestamp,
        seek,
        resetPendingAutoRepeatTargetTimestamp,
        mediaAdapter,
        applyOffset,
        updatePlaybackRate,
        setDisabledSubtitleTracks,
        wasPlayingWhenMiningStarted,
        setWasPlayingWhenMiningStarted,
        seekableSubtitleCollection,
        channelId,
        setLastJumpToTopTimestamp,
        selectedAudioTrack,
        playbackRate,
        mousePositionRef,
        playModeEnabled,
        subtitleCollection,
        appBarHeight,
        classes,
        subtitlePlayerResizing,
        audioTracks,
        offset,
        loadingSubtitles,
        lastJumpToTopTimestamp,
        disabledSubtitleTracks,
        handleSubtitlePlayerResizeStart,
        handleSubtitlePlayerResizeEnd,
        autoPauseContext,
    };
}
