import React from 'react';
import { useEffect, useCallback } from 'react';
import { CardTextFieldValues, PlayMode, PostMineAction, SubtitleModel } from '@/lib';
import { isTrackAutoCopyable } from '@/lib/settings';
import { surroundingSubtitles } from '@/lib/util';
import PlayModeManager from '../../services/play-mode-manager';
import { createBlobUrl } from '@/lib/blob-url';
import { SeekTimestampCommand } from '@/lib/web-socket-client';
import { type PlayerProps, pause } from './model';
import { usePlaybackTimeline } from './usePlaybackTimeline';
import { usePlaybackControls } from './usePlaybackControls';

export function usePlayerShortcuts(
    {
        dictionaryProvider,
        settings,
        keyBinder,
        extension,
        appBarHidden,
        videoFullscreen,
        tab,
        onCopy,
        onPlayModeChangedViaBind,
        disableKeyEvents,
        rewindSubtitle,
        webSocketClient,
    }: PlayerProps,
    {
        clock,
        mediaAdapter,
        seek,
        calculateLength,
        videoFileUrl,
        channel,
        subtitleFiles,
        videoFile,
        selectedAudioTrack,
        playbackRate,
        mousePositionRef,
        applyOffset,
        updatePlaybackRate,
        setPlayModes,
        setDisabledSubtitleTracks,
        setLastJumpToTopTimestamp,
        playModeEnabled,
        playModesRef,
        subtitleCollection,
        subtitlesRef,
    }: ReturnType<typeof usePlaybackTimeline>,
    { play }: ReturnType<typeof usePlaybackControls>
) {
    const handlePlay = useCallback(() => play(clock, mediaAdapter, true), [clock, mediaAdapter, play]);
    const handlePause = useCallback(() => pause(clock, mediaAdapter, true), [clock, mediaAdapter]);
    const handleSeek = useCallback(
        async (progress: number) => {
            const playing = clock.running;

            if (playing) {
                clock.stop();
            }

            await seek(progress * calculateLength(), clock, true, true);

            if (playing) {
                clock.start();
            }
        },
        [clock, seek]
    );

    const handleSeekToTimestamp = useCallback(
        async (time: number, shouldPlay: boolean) => {
            if (!shouldPlay) {
                pause(clock, mediaAdapter, true);
            }

            await seek(time, clock, true, true);

            if (shouldPlay && !clock.running) {
                // play method will start the clock again
                play(clock, mediaAdapter, true);
            }
        },
        [clock, seek, play, mediaAdapter]
    );

    const handleCopyFromSubtitlePlayer = useCallback(
        async (
            subtitle: SubtitleModel,
            surroundingSubtitles: SubtitleModel[],
            postMineAction: PostMineAction,
            forceUseGivenSubtitle?: boolean,
            cardTextFieldValues?: CardTextFieldValues
        ) => {
            if (videoFileUrl) {
                if (forceUseGivenSubtitle) {
                    channel?.copy(postMineAction, subtitle, surroundingSubtitles, cardTextFieldValues);
                } else {
                    // Let VideoPlayer do the copying to ensure copied subtitle is consistent with the VideoPlayer clock
                    channel?.copy(postMineAction);
                }
            } else {
                onCopy(
                    {
                        subtitle,
                        surroundingSubtitles,
                        subtitleFileName: subtitleFiles?.[subtitle.track]?.name ?? '',
                        mediaTimestamp: clock.time(calculateLength()),
                        file:
                            videoFile === undefined
                                ? undefined
                                : {
                                      name: videoFile.name,
                                      audioTrack: selectedAudioTrack,
                                      playbackRate,
                                      blobUrl: createBlobUrl(videoFile),
                                  },
                        ...cardTextFieldValues,
                    },
                    postMineAction,
                    undefined
                );
            }
        },
        [channel, onCopy, clock, videoFile, videoFileUrl, subtitleFiles, selectedAudioTrack, playbackRate]
    );

    const handleMouseMove = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
        mousePositionRef.current.x = e.screenX;
        mousePositionRef.current.y = e.screenY;
    }, []);

    const handleAudioTrackSelected = useCallback(
        async (id: string) => {
            channel?.audioTrackSelected(id);
            pause(clock, mediaAdapter, true);

            await seek(0, clock, true, true);

            if (clock.running) {
                play(clock, mediaAdapter, true);
            }
        },
        [channel, clock, mediaAdapter, seek, play]
    );

    const handleOffsetChange = useCallback(
        (offset: number) => {
            const length = calculateLength();
            applyOffset(Math.max(-length || 0, offset), true);
        },
        [applyOffset]
    );

    const handlePlaybackRateChange = useCallback(
        (playbackRate: number) => {
            updatePlaybackRate(playbackRate, true);
        },
        [updatePlaybackRate]
    );

    const handlePlayMode = useCallback((targetMode: PlayMode) => {
        setPlayModes((prevModes) => {
            const manager = new PlayModeManager(prevModes);
            return manager.toggle(targetMode);
        });
    }, []);

    const handleToggleSubtitleTrack = useCallback(
        (track: number) =>
            setDisabledSubtitleTracks((tracks) => {
                const newTracks = { ...tracks };
                newTracks[track] = !tracks[track];
                return newTracks;
            }),
        []
    );

    const handleSubtitlesHighlighted = useCallback(
        (subtitles: SubtitleModel[]) => {
            if (subtitles.length === 0 || !settings.autoCopyCurrentSubtitle || !document.hasFocus()) {
                return;
            }

            const text = subtitles
                .filter((s) => isTrackAutoCopyable(settings.autoCopyableTracks, s.track))
                .map((s) => s.text)
                .join('\n');

            if (text) {
                navigator.clipboard.writeText(text).catch((e) => {
                    // ignore
                });
            }
        },
        [settings.autoCopyCurrentSubtitle, settings.autoCopyableTracks]
    );

    useEffect(() => {
        if (tab) {
            return;
        }

        const interval = setInterval(async () => {
            const progress = clock.progress(calculateLength());

            if (progress >= 1) {
                pause(clock, mediaAdapter, true);

                await seek(0, clock, true, true);
                setLastJumpToTopTimestamp(Date.now());
            }
        }, 1000);

        return () => clearInterval(interval);
    }, [clock, mediaAdapter, seek, tab]);

    useEffect(() => {
        const unbind = keyBinder.bindPlay(
            (event) => {
                event.preventDefault();

                if (clock.running) {
                    pause(clock, mediaAdapter, true);
                } else {
                    play(clock, mediaAdapter, true);
                }
            },
            () => disableKeyEvents
        );

        return () => unbind();
    }, [keyBinder, clock, mediaAdapter, disableKeyEvents, play]);

    useEffect(() => {
        return keyBinder.bindAdjustPlaybackRate(
            (event, increase) => {
                event.preventDefault();
                if (increase) {
                    updatePlaybackRate(Math.min(5, playbackRate + settings.speedChangeStep), true);
                } else {
                    updatePlaybackRate(Math.max(0.1, playbackRate - settings.speedChangeStep), true);
                }
            },
            () => disableKeyEvents
        );
    }, [updatePlaybackRate, playbackRate, settings.speedChangeStep, disableKeyEvents, keyBinder]);

    const togglePlayMode = useCallback(
        (event: KeyboardEvent, targetMode: PlayMode) => {
            if (!playModeEnabled) {
                return;
            }

            event.preventDefault();

            setPlayModes((prevModes) => {
                const manager = new PlayModeManager(prevModes);
                const newModes = manager.toggle(targetMode, ({ shouldResetPlaybackRate }) => {
                    if (shouldResetPlaybackRate) {
                        updatePlaybackRate(1, true);
                    }
                });

                // Update ref immediately to prevent race conditions with interval callbacks
                playModesRef.current = newModes;

                channel?.playModes(newModes);
                onPlayModeChangedViaBind(prevModes, targetMode);

                return newModes;
            });
        },
        [playModeEnabled, updatePlaybackRate, channel, onPlayModeChangedViaBind]
    );

    useEffect(() => {
        return keyBinder.bindAutoPause(
            (event) => togglePlayMode(event, PlayMode.autoPause),
            () => disableKeyEvents
        );
    }, [togglePlayMode, keyBinder, disableKeyEvents]);

    useEffect(() => {
        return keyBinder.bindCondensedPlayback(
            (event) => togglePlayMode(event, PlayMode.condensed),
            () => disableKeyEvents
        );
    }, [togglePlayMode, keyBinder, disableKeyEvents]);

    useEffect(() => {
        return keyBinder.bindFastForwardPlayback(
            (event) => togglePlayMode(event, PlayMode.fastForward),
            () => disableKeyEvents
        );
    }, [togglePlayMode, keyBinder, disableKeyEvents]);

    useEffect(() => {
        return keyBinder.bindToggleRepeat(
            (event) => {
                const length = calculateLength();
                const timestamp = clock.time(length);
                const slice = subtitleCollection.subtitlesAt(timestamp);

                if (slice.showing.length > 0) {
                    togglePlayMode(event, PlayMode.repeat);
                }
            },
            () => disableKeyEvents
        );
    }, [keyBinder, disableKeyEvents, togglePlayMode, subtitleCollection, clock]);

    useEffect(() => channel?.appBarToggle(appBarHidden), [channel, appBarHidden]);
    useEffect(() => channel?.fullscreenToggle(videoFullscreen), [channel, videoFullscreen]);

    useEffect(() => {
        if (rewindSubtitle?.start === undefined) {
            return;
        }

        pause(clock, mediaAdapter, true);

        seek(rewindSubtitle.start, clock, true, true);
    }, [clock, rewindSubtitle?.start, mediaAdapter, seek]);

    useEffect(() => {
        const unsubscribeSeek = dictionaryProvider.onRequestStatisticsSeek((timestamp) => {
            void seek(timestamp, clock, true);
        });
        const unsubscribeMine = dictionaryProvider.onRequestStatisticsMineSentences((_mediaId, indexes) => {
            const subtitleIndex = indexes[0];
            if (subtitleIndex === undefined) return;
            const subtitles = subtitlesRef.current;
            const subtitle = subtitles?.[subtitleIndex];
            if (!subtitle) return;
            void handleCopyFromSubtitlePlayer(
                subtitle,
                surroundingSubtitles(
                    subtitles,
                    subtitle.index,
                    settings.surroundingSubtitlesCountRadius,
                    settings.surroundingSubtitlesTimeRadius
                ),
                settings.clickToMineDefaultAction,
                true
            );
        });

        return () => {
            unsubscribeSeek();
            unsubscribeMine();
        };
    }, [clock, dictionaryProvider, handleCopyFromSubtitlePlayer, seek, settings]);

    useEffect(() => {
        if (!webSocketClient) {
            return;
        }

        webSocketClient.onSeekTimestamp = async ({ body: { timestamp } }: SeekTimestampCommand) => {
            seek(timestamp * 1000, clock, true, true);
        };
    }, [webSocketClient, extension, seek, clock]);
    return {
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
    };
}
