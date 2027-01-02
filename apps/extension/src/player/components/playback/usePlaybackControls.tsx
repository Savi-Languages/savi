import { useEffect, useCallback } from 'react';
import { PlayMode, PostMinePlayback } from '@/lib';
import Clock from '../../services/clock';
import MediaAdapter from '../../services/media-adapter';
import { createBlobUrl } from '@/lib/blob-url';
import { type PlayerProps, pause } from './model';
import { usePlaybackTimeline } from './usePlaybackTimeline';

export function usePlaybackControls(
    {
        subtitles,
        settings,
        videoFrameRef,
        videoChannelRef,
        videoPopOut,
        miningContext,
        origin,
        onCopy,
        onAnkiDialogRequest,
        onLoadFiles,
    }: PlayerProps,
    {
        playModesRef,
        pendingAutoRepeatTargetTimestamp,
        seek,
        resetPendingAutoRepeatTargetTimestamp,
        channel,
        clock,
        mediaAdapter,
        applyOffset,
        calculateLength,
        updatePlaybackRate,
        subtitleFiles,
        videoFile,
        setPlayModes,
        playModes,
        setSelectedAudioTrack,
        setDisabledSubtitleTracks,
        wasPlayingWhenMiningStarted,
        setWasPlayingWhenMiningStarted,
        seekableSubtitleCollection,
        videoFileUrl,
        channelId,
        setLastJumpToTopTimestamp,
    }: ReturnType<typeof usePlaybackTimeline>
) {
    const play = useCallback(
        (clock: Clock, mediaAdapter: MediaAdapter, forwardToMedia: boolean) => {
            if (
                (playModesRef.current.has(PlayMode.repeat) || playModesRef.current.has(PlayMode.autoPause)) &&
                pendingAutoRepeatTargetTimestamp.current !== undefined
            ) {
                seek(pendingAutoRepeatTargetTimestamp.current, clock, forwardToMedia);
                resetPendingAutoRepeatTargetTimestamp();
            }

            clock.start();

            if (forwardToMedia) {
                mediaAdapter.play();
            }
        },
        [seek, resetPendingAutoRepeatTargetTimestamp]
    );

    useEffect(
        () => channel?.onPlay((forwardToMedia) => play(clock, mediaAdapter, forwardToMedia)),
        [channel, mediaAdapter, clock, play]
    );
    useEffect(
        () => channel?.onPause((forwardToMedia) => pause(clock, mediaAdapter, forwardToMedia)),
        [channel, mediaAdapter, clock]
    );
    useEffect(() => {
        return channel?.onOffset((offset) => applyOffset(Math.max(-calculateLength() || 0, offset), false));
    }, [channel, applyOffset]);
    useEffect(() => channel?.onPlaybackRate(updatePlaybackRate), [channel, updatePlaybackRate]);
    useEffect(
        () =>
            channel?.onCopy(
                (
                    subtitle,
                    surroundingSubtitles,
                    cardTextFieldValues,
                    audio,
                    image,
                    url,
                    postMineAction,
                    id,
                    mediaTimestamp
                ) =>
                    onCopy(
                        {
                            subtitle,
                            surroundingSubtitles,
                            subtitleFileName: subtitle ? (subtitleFiles?.[subtitle.track]?.name ?? '') : '',
                            ...cardTextFieldValues,
                            mediaTimestamp: mediaTimestamp ?? 0,
                            file: videoFile
                                ? {
                                      name: videoFile.name,
                                      blobUrl: createBlobUrl(videoFile),
                                      audioTrack: channel?.selectedAudioTrack,
                                      playbackRate: channel?.playbackRate,
                                  }
                                : undefined,
                            audio,
                            image,
                            url,
                        },
                        postMineAction,
                        id
                    )
            ),
        [channel, onCopy, videoFile, subtitleFiles]
    );
    useEffect(
        () =>
            channel?.onPlayModes((playModes) => {
                playModesRef.current = playModes;
                setPlayModes(playModes);
                channel?.playModes(playModes);
            }),
        [channel, playModes]
    );
    useEffect(
        () =>
            channel?.onCurrentTime(async (currentTime, forwardToMedia) => {
                const playing = clock.running;

                if (playing) {
                    clock.stop();
                }

                // When forwardToMedia is false, the message came from the video element's seeked event,
                // which is typically triggered by user actions (progress bar, keyboard shortcuts)
                const isUserInitiated = !forwardToMedia;

                await seek(currentTime * 1000, clock, forwardToMedia, isUserInitiated);

                if (playing) {
                    clock.start();
                }
            }),
        [channel, clock, seek]
    );
    useEffect(
        () =>
            channel?.onAudioTrackSelected(async (id) => {
                const playing = clock.running;

                if (playing) {
                    clock.stop();
                }

                await mediaAdapter.onReady();
                if (playing) {
                    clock.start();
                }

                setSelectedAudioTrack(id);
            }),
        [channel, clock, mediaAdapter]
    );
    useEffect(() => channel?.onAnkiDialogRequest(() => onAnkiDialogRequest()), [channel, onAnkiDialogRequest]);
    useEffect(
        () =>
            channel?.onToggleSubtitleTrackInList((track) =>
                setDisabledSubtitleTracks((tracks) => {
                    const newTracks = { ...tracks };
                    newTracks[track] = !tracks[track];
                    return newTracks;
                })
            ),
        [channel]
    );
    useEffect(() => channel?.onLoadFiles(() => onLoadFiles?.()), [channel, onLoadFiles]);

    useEffect(() => {
        return miningContext.onEvent('stopped-mining', () => {
            switch (settings.postMiningPlaybackState) {
                case PostMinePlayback.play:
                    play(clock, mediaAdapter, true);
                    break;
                case PostMinePlayback.pause:
                    pause(clock, mediaAdapter, true);
                    break;
                case PostMinePlayback.remember:
                    if (wasPlayingWhenMiningStarted) {
                        play(clock, mediaAdapter, true);
                    }
                    break;
            }
        });
    }, [miningContext, settings, wasPlayingWhenMiningStarted, clock, mediaAdapter, play]);

    useEffect(() => {
        return miningContext.onEvent('started-mining', () => {
            if (clock.running) {
                pause(clock, mediaAdapter, true);
                setWasPlayingWhenMiningStarted(true);
            } else {
                setWasPlayingWhenMiningStarted(false);
            }
        });
    }, [miningContext, clock, mediaAdapter]);

    useEffect(() => {
        if (!playModes.has(PlayMode.condensed)) {
            return;
        }

        if (!subtitles || subtitles.length === 0) {
            return;
        }

        let seeking = false;
        let expectedSeekTime = 1000;

        const interval = setInterval(async () => {
            const timestamp = clock.time(calculateLength());
            const slice = seekableSubtitleCollection.subtitlesAt(timestamp);

            if (slice.nextToShow && slice.nextToShow.length > 0) {
                const nextSubtitle = slice.nextToShow[0];

                if (nextSubtitle.start - timestamp < expectedSeekTime + 500) {
                    return;
                }

                const playing = clock.running;

                if (pendingAutoRepeatTargetTimestamp.current !== undefined) {
                    return;
                }

                if (playing) {
                    clock.stop();
                }
                if (!seeking) {
                    seeking = true;
                    const t0 = Date.now();
                    await seek(nextSubtitle.start, clock, true);
                    expectedSeekTime = Date.now() - t0;
                    seeking = false;
                }
                if (playing) {
                    clock.start();
                }
            }
        }, 100);

        return () => clearInterval(interval);
    }, [subtitles, seekableSubtitleCollection, playModes, clock, settings.seekableTracks, seek]);

    useEffect(() => {
        if (!playModes.has(PlayMode.fastForward)) {
            return;
        }

        if (!subtitles || subtitles.length === 0) {
            return;
        }

        const interval = setInterval(async () => {
            if (!playModesRef.current.has(PlayMode.fastForward)) return;

            const timestamp = clock.time(calculateLength());
            const slice = seekableSubtitleCollection.subtitlesAt(timestamp);

            if (
                slice.showing.length === 0 &&
                (slice.nextToShow === undefined ||
                    (slice.nextToShow.length > 0 && slice.nextToShow[0].start - timestamp > 1000))
            ) {
                updatePlaybackRate(settings.fastForwardModePlaybackRate, true);
            } else {
                updatePlaybackRate(1, true);
            }
        }, 100);

        return () => clearInterval(interval);
    }, [
        updatePlaybackRate,
        seekableSubtitleCollection,
        clock,
        subtitles,
        playModes,
        settings.fastForwardModePlaybackRate,
        settings.seekableTracks,
    ]);

    useEffect(() => {
        if (videoPopOut && videoFileUrl && channelId) {
            window.open(
                origin + '?video=' + encodeURIComponent(videoFileUrl) + '&channel=' + channelId + '&popout=true',
                'asbplayer-video-' + videoFileUrl,
                'resizable,width=800,height=450'
            );
        }

        setLastJumpToTopTimestamp(Date.now());
    }, [videoPopOut, channelId, videoFileUrl, videoFrameRef, videoChannelRef, origin]);
    return { play };
}
