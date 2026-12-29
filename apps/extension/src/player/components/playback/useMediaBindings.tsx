import React from 'react';
import { useEffect, useMemo, useCallback } from 'react';
import { v4 as uuidv4 } from 'uuid';
import { PlayMode, RequestSubtitlesResponse, TokenizedSubtitleModel } from '@/lib';
import { ApplyStrategy, TokenState } from '@/lib/settings';
import { SubtitleCollection } from '@/lib/subtitle-collection';
import { HoveredToken, SubtitleAnnotations } from '@/lib/subtitle-annotations';
import { timeDurationDisplay, ensureStoragePersisted } from '@/lib/util';
import BroadcastChannelVideoProtocol from '../../services/broadcast-channel-video-protocol';
import ChromeTabVideoProtocol from '../../services/chrome-tab-video-protocol';
import { DisplaySubtitleModel } from '../SubtitlePlayer';
import VideoChannel from '../../services/video-channel';
import { type PlayerProps, subtitleCollectionOptions, subtitlesForPlayer, trackLength } from './model';
import { usePlaybackTimeline } from './usePlaybackTimeline';

export function useMediaBindings(
    {
        subtitles,
        mediaId,
        subtitleReader,
        dictionaryProvider,
        settingsProvider,
        settings,
        keyBinder,
        extension,
        videoChannelRef,
        hideSubtitlePlayer,
        videoPopOut,
        tab,
        onError,
        onUnloadVideo,
        onLoaded,
        onAppBarToggle,
        onHideSubtitlePlayer,
        onVideoPopOut,
        onSubtitles,
        disableKeyEvents,
    }: PlayerProps,
    {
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
    }: ReturnType<typeof usePlaybackTimeline>
) {
    useEffect(() => {
        if (!videoFile && !tab) {
            return;
        }

        let channel: VideoChannel;

        if (videoFile) {
            const channelId = uuidv4();
            channel = new VideoChannel(new BroadcastChannelVideoProtocol(channelId));
            setChannelId(channelId);
            onLoaded([videoFile]);
        } else {
            channel = new VideoChannel(new ChromeTabVideoProtocol(tab!.id, tab!.src, extension));
            channel.init();
        }

        if (videoChannelRef) {
            videoChannelRef.current = channel;
        }

        setChannel(channel);

        return () => {
            clock.setTime(0);
            clock.stop();
            channel.close();
        };
    }, [clock, videoPopOut, videoFile, tab, extension, videoChannelRef, onLoaded]);

    useEffect(() => {
        async function init() {
            const offset = playbackPreferencesRef.current?.offset ?? 0;
            setOffset(offset);
            let subtitles: DisplaySubtitleModel[] | undefined;

            if (subtitleFiles !== undefined && subtitleFiles.length > 0) {
                setLoadingSubtitles(true);

                try {
                    const nodes = await subtitleReader.subtitles(subtitleFiles, flattenSubtitleFiles);
                    const length = nodes.length > 0 ? nodes[nodes.length - 1].end + offset : 0;

                    subtitles = nodes.map((s, i) => ({
                        text: s.text,
                        textImage: s.textImage,
                        start: s.start + offset,
                        originalStart: s.start,
                        end: s.end + offset,
                        originalEnd: s.end,
                        displayTime: timeDurationDisplay(s.start + offset, length),
                        track: s.track,
                        index: i,
                        tokenization: s.tokenization,
                    }));

                    setSubtitlesSentThroughChannel(false);
                    onSubtitles(subtitles);
                    setPlayModes((playModes) =>
                        !subtitles || subtitles.length === 0 ? new Set([PlayMode.normal]) : playModes
                    );
                } catch (e) {
                    onError(e);
                    onSubtitles([]);
                } finally {
                    setLoadingSubtitles(false);
                }
            } else {
                subtitles = undefined;
                setPlayModes(new Set([PlayMode.normal]));
            }
        }

        init().then(() => onLoaded(subtitleFiles ?? []));
    }, [subtitleReader, onLoaded, onError, subtitleFiles, flattenSubtitleFiles, onSubtitles]);

    useEffect(() => {
        if (tab) {
            const newCol = new SubtitleCollection<DisplaySubtitleModel>(subtitleCollectionOptions);
            newCol.setSubtitles(subtitlesRef.current ?? []);
            setSubtitleCollection(newCol);
            subtitleCollectionRef.current = newCol;
            return; // Handled by extension
        }
        if (!mediaId) return;

        const subtitleAnnotations = new SubtitleAnnotations(
            dictionaryProvider,
            settingsProvider,
            subtitleCollectionOptions,
            mediaId,
            (updatedSubtitles) => {
                const playerSubtitles = subtitlesForPlayer(updatedSubtitles);
                if (channel) channel.subtitlesUpdated(updatedSubtitles);
                onSubtitles((prevSubtitles) => {
                    if (!prevSubtitles?.length) return prevSubtitles;
                    const allSubtitles = prevSubtitles.slice();
                    for (const s of playerSubtitles) {
                        allSubtitles[s.index] = {
                            ...allSubtitles[s.index],
                            text: s.text,
                            tokenization: s.tokenization,
                        };
                    }
                    return allSubtitles;
                });
            },
            () => clockRef.current.time(calculateLength())
        );
        if (subtitlesRef.current) subtitleAnnotations.setSubtitles(subtitlesRef.current);
        subtitleAnnotations.bind();
        setSubtitleCollection(subtitleAnnotations);
        subtitleCollectionRef.current = subtitleAnnotations;
        return () => {
            if (!(subtitleCollectionRef.current instanceof SubtitleAnnotations)) return;
            subtitleCollectionRef.current.unbind();
        };
    }, [channel, dictionaryProvider, settingsProvider, mediaId, tab, onSubtitles]);

    useEffect(() => {
        if (!subtitleCollectionRef.current) return;
        subtitleCollectionRef.current.setSubtitles(subtitles);
    }, [subtitles]);

    useEffect(() => {
        if (!(subtitleCollectionRef.current instanceof SubtitleAnnotations)) return;
        subtitleCollectionRef.current.settingsUpdated(settings);
    }, [settings]);

    useEffect(() => {
        return channel?.onSubtitlesUpdated((updatedSubtitles) => {
            const playerSubtitles = subtitlesForPlayer(updatedSubtitles);
            onSubtitles((prevSubtitles) => {
                if (!prevSubtitles?.length) return prevSubtitles;
                const allSubtitles = prevSubtitles.slice();
                for (const s of playerSubtitles) {
                    // FIXME: Primitive check to ensure we don't apply a color update from a completely different subtitle or subtitle file.
                    // We should probably have a hash or ID associated with the subtitle file this color update is for.
                    const updatedText = (s as TokenizedSubtitleModel).originalText ?? s.text;
                    const prevText =
                        (allSubtitles[s.index] as TokenizedSubtitleModel)?.originalText ?? allSubtitles[s.index]?.text;
                    if (updatedText === prevText) {
                        allSubtitles[s.index] = {
                            ...allSubtitles[s.index],
                            text: s.text,
                            tokenization: s.tokenization,
                        };
                    }
                }
                return allSubtitles;
            });
        });
    }, [channel, onSubtitles]);

    useEffect(() => {
        if (!tab) return; // Only matters for extension

        // If the user is on the app's tab in the same window where the chrome side panel is now displaying
        // the mining history, the subtitle side panel on the video will not receive the updated subtitles.
        // Once the subtitle side panel is active, we only need to refresh the colors once to get anything missed.
        (async () => {
            if (!subtitlesRef.current) return;
            const response = (await extension.requestSubtitles(tab.id, tab.src)) as
                | RequestSubtitlesResponse
                | undefined;
            if (!response) return;
            const { subtitles: updatedSubtitles } = response;
            const playerSubtitles = subtitlesForPlayer(updatedSubtitles);
            onSubtitles((prevSubtitles) => {
                if (!prevSubtitles?.length) return prevSubtitles;
                const allSubtitles = prevSubtitles.slice();
                for (const s of playerSubtitles) {
                    // FIXME: Primitive check to ensure we don't apply a color update from a completely different subtitle or subtitle file.
                    // We should probably have a hash or ID associated with the subtitle file this color update is for.
                    const updatedText = (s as TokenizedSubtitleModel).originalText ?? s.text;
                    const prevText =
                        (allSubtitles[s.index] as TokenizedSubtitleModel).originalText ?? allSubtitles[s.index].text;
                    if (updatedText === prevText) {
                        allSubtitles[s.index] = {
                            ...allSubtitles[s.index],
                            text: s.text,
                            tokenization: s.tokenization,
                        };
                    }
                }
                return allSubtitles;
            });
        })();

        const removeCardUpdatedDialog = channel?.onCardUpdatedDialog(() =>
            extension.cardUpdatedDialog(tab.id, tab.src)
        );
        const removeCardExportedDialog = channel?.onCardExportedDialog(() =>
            extension.cardExportedDialog(tab.id, tab.src)
        );
        return () => {
            if (removeCardUpdatedDialog) removeCardUpdatedDialog();
            if (removeCardExportedDialog) removeCardExportedDialog();
        };
    }, [channel, extension, tab, onSubtitles]);

    const hoveredToken = useMemo(() => new HoveredToken(), []);

    const handleMouseOver = useCallback(
        (e: React.MouseEvent) => hoveredToken.handleMouseOver(e.nativeEvent),
        [hoveredToken]
    );

    const handleMouseOut = useCallback(
        (e: React.MouseEvent) => hoveredToken.handleMouseOut(e.nativeEvent),
        [hoveredToken]
    );

    useEffect(() => {
        return keyBinder.bindMarkHoveredToken(
            (event, tokenStatus) => {
                const res = hoveredToken.parse();
                if (!res) return;
                void ensureStoragePersisted();
                event.preventDefault();
                event.stopImmediatePropagation();
                const applyStates = ApplyStrategy.ADD;
                if (subtitleCollectionRef.current instanceof SubtitleAnnotations) {
                    void subtitleCollectionRef.current.saveTokenLocal(
                        res.track,
                        res.token,
                        tokenStatus,
                        [],
                        applyStates
                    );
                    return;
                }
                if (!tab) return;
                void extension.saveTokenLocal(tab.id, tab.src, res.track, res.token, tokenStatus, [], applyStates);
            },
            () => disableKeyEvents
        );
    }, [hoveredToken, keyBinder, disableKeyEvents, tab, extension]);

    useEffect(() => {
        return keyBinder.bindToggleHoveredTokenIgnored(
            (event) => {
                const res = hoveredToken.parse();
                if (!res) return;
                void ensureStoragePersisted();
                event.preventDefault();
                event.stopImmediatePropagation();
                const states = [TokenState.IGNORED];
                const applyStates = ApplyStrategy.TOGGLE;
                if (subtitleCollectionRef.current instanceof SubtitleAnnotations) {
                    void subtitleCollectionRef.current.saveTokenLocal(res.track, res.token, null, states, applyStates);
                    return;
                }
                if (!tab) return;
                void extension.saveTokenLocal(tab.id, tab.src, res.track, res.token, null, states, applyStates);
            },
            () => disableKeyEvents
        );
    }, [hoveredToken, keyBinder, disableKeyEvents, tab, extension]);

    useEffect(() => {
        return channel?.onSaveTokenLocal((track, token, status, states, applyStates) => {
            if (!(subtitleCollectionRef.current instanceof SubtitleAnnotations)) return;
            subtitleCollectionRef.current.saveTokenLocal(track, token, status, states, applyStates);
        });
    }, [channel]);

    useEffect(() => {
        setSubtitlesSentThroughChannel(false);
    }, [channel]);

    useEffect(
        () => channel?.onExit(() => videoFileUrl && onUnloadVideo(videoFileUrl)),
        [channel, onUnloadVideo, videoFileUrl]
    );
    useEffect(() => channel?.onPopOutToggle(() => onVideoPopOut()), [channel, onVideoPopOut]);
    useEffect(() => channel?.onHideSubtitlePlayerToggle(onHideSubtitlePlayer), [channel, onHideSubtitlePlayer]);
    useEffect(() => channel?.onAppBarToggle(onAppBarToggle), [channel, onAppBarToggle]);
    useEffect(
        () =>
            channel?.onReady(() => {
                return channel?.ready(trackLength(channel, subtitles), videoFile?.name);
            }),
        [channel, subtitles, videoFile]
    );
    useEffect(() => {
        if (
            channel === undefined ||
            subtitles === undefined ||
            subtitlesSentThroughChannel ||
            subtitleFiles === undefined ||
            subtitleFiles.length === 0
        ) {
            return;
        }

        return channel.onReady(() => {
            setSubtitlesSentThroughChannel(true);
            channel.subtitles(
                subtitles,
                flattenSubtitleFiles ? [subtitleFiles[0].name] : subtitleFiles.map((f) => f.name)
            );
        });
    }, [subtitles, channel, flattenSubtitleFiles, subtitleFiles, subtitlesSentThroughChannel]);
    useEffect(() => channel?.onReady(() => channel?.subtitleSettings(settings)), [channel, settings]);
    useEffect(
        () => channel?.onReady(() => channel?.hideSubtitlePlayerToggle(hideSubtitlePlayer)),
        [channel, hideSubtitlePlayer]
    );
    useEffect(() => channel?.ankiSettings(settings), [channel, settings]);
    useEffect(() => channel?.miscSettings(settings), [channel, settings]);
    useEffect(() => channel?.playModes(playModes), [channel, playModes]);
    useEffect(
        () =>
            channel?.onReady(() => {
                if (channel?.audioTracks && channel?.audioTracks?.length > 1) {
                    setAudioTracks(channel?.audioTracks);
                    setSelectedAudioTrack(channel?.selectedAudioTrack);
                } else {
                    setAudioTracks(undefined);
                    setSelectedAudioTrack(undefined);
                }
            }),
        [channel]
    );
    useEffect(
        () =>
            channel?.onReady((paused) => {
                if (channel) {
                    clock.setTime(channel.currentTime * 1000);
                }

                if (paused) {
                    clock.stop();
                } else {
                    clock.start();
                }

                if (channel?.playbackRate) {
                    clock.rate = channel.playbackRate;
                    setPlaybackRate(channel.playbackRate);
                }
            }),
        [channel, clock]
    );
    return { handleMouseOver, handleMouseOut };
}
