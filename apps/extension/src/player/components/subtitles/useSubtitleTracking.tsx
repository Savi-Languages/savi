import { sentenceStart } from '@savi/shared/sentence-playback';
import { useCallback, useEffect, useState, useRef } from 'react';
import { ListRange, TableVirtuosoHandle } from 'react-virtuoso';
import { keysAreEqual } from '../../services/util';
import { isTrackSeekable } from '@/lib/settings';
import { useTranslation } from 'react-i18next';
import { SubtitleModel, AutoPauseContext } from '@/lib';
import { SubtitleCollection } from '@/lib/subtitle-collection';
import {
    renderRichTextWindow,
    emptyRichTextWindow,
    RichTextWindow,
    SubtitleAnnotations,
} from '@/lib/subtitle-annotations';
import Clock from '../../services/clock';
import { useAppBarHeight } from '@/lib/hooks/use-app-bar-height';
import { useSubtitleFind } from '../../hooks/use-subtitle-find';
import type { DisplaySubtitleModel } from './rows';
import { type SubtitlePlayerProps, useSubtitlePlayerStyles } from './layout';

export function useSubtitleTracking({
    clock,
    onSeek,
    onOffsetChange,
    onSubtitlesHighlighted,
    autoPauseContext,
    subtitles,
    subtitleCollection,
    length,
    mediaDurationMs,
    jumpToSubtitle,
    onJumpToSubtitleHandled,
    resizable,
    drawerOpen,
    appBarHidden,
    disableKeyEvents,
    lastJumpToTopTimestamp,
    hidden,
    settings,
    keyBinder,
}: SubtitlePlayerProps) {
    const settingsRef = useRef(settings);
    settingsRef.current = settings;
    const onSeekRef = useRef(onSeek);
    onSeekRef.current = onSeek;
    const { t } = useTranslation();
    const clockRef = useRef<Clock>(clock);
    clockRef.current = clock;
    const subtitleListRef = useRef<DisplaySubtitleModel[]>(undefined);
    subtitleListRef.current = subtitles;

    const virtuosoRef = useRef<TableVirtuosoHandle>(null);
    const scrollerElementRef = useRef<HTMLElement | null>(null);
    const handleScrollerRef = useCallback((element: HTMLElement | Window | null) => {
        scrollerElementRef.current = element instanceof HTMLElement ? element : null;
    }, []);

    const richTextWindowRef = useRef<RichTextWindow>(emptyRichTextWindow());
    const visibleRangeRef = useRef<ListRange>({ startIndex: 0, endIndex: 0 });
    const handleVisibleRangeChanged = useCallback((range: ListRange) => {
        visibleRangeRef.current = range;
    }, []);

    const handleRangeChanged = useCallback(
        (range: ListRange) => {
            handleVisibleRangeChanged(range);
            if (!subtitleListRef.current?.length) return;
            const windowSubtitles = subtitleListRef.current.slice(range.startIndex, range.endIndex + 1);
            richTextWindowRef.current = renderRichTextWindow(
                richTextWindowRef.current,
                windowSubtitles,
                'subtitlePlayer',
                settings.dictionaryTracks
            );
        },
        [settings.dictionaryTracks, handleVisibleRangeChanged]
    );

    useEffect(() => {
        const range = richTextWindowRef.current.range;
        richTextWindowRef.current = emptyRichTextWindow();
        if (range && subtitles?.length) {
            const windowSubtitles = subtitles.slice(range.min, range.max + 1);
            richTextWindowRef.current = renderRichTextWindow(
                richTextWindowRef.current,
                windowSubtitles,
                'subtitlePlayer',
                settings.dictionaryTracks
            );
        }
    }, [subtitles, settings.dictionaryTracks]);

    const subtitleCollectionRef = useRef<SubtitleAnnotations | SubtitleCollection<DisplaySubtitleModel>>(
        subtitleCollection
    );
    subtitleCollectionRef.current = subtitleCollection;

    const highlightedSubtitleIndexesRef = useRef<{ [index: number]: boolean }>({});
    const [currentSubtitleIndexes, setCurrentSubtitleIndexes] = useState<{ [index: number]: boolean }>({});
    const [selectedSubtitleIndexes, setSelectedSubtitleIndexes] = useState<boolean[]>();
    const [highlightedJumpToSubtitleIndex, setHighlightedJumpToSubtitleIndex] = useState<number>();
    const disableKeyEventsRef = useRef<boolean>(disableKeyEvents);
    disableKeyEventsRef.current = disableKeyEvents;
    const lengthRef = useRef<number>(0);
    lengthRef.current = length;
    const mediaDurationRef = useRef(mediaDurationMs);
    mediaDurationRef.current = mediaDurationMs;
    const hiddenRef = useRef<boolean>(false);
    hiddenRef.current = hidden;
    const lastScrollTimestampRef = useRef<number>(0);
    const requestAnimationRef = useRef<number>(undefined);
    const drawerOpenRef = useRef<boolean>(undefined);
    drawerOpenRef.current = drawerOpen;
    const appBarHeight = useAppBarHeight();
    const classes = useSubtitlePlayerStyles({ resizable, appBarHidden, appBarHeight });
    const autoPauseContextRef = useRef<AutoPauseContext>(undefined);
    autoPauseContextRef.current = autoPauseContext;
    const onSubtitlesHighlightedRef = useRef<(subtitles: SubtitleModel[]) => void>(undefined);
    onSubtitlesHighlightedRef.current = onSubtitlesHighlighted;
    const find = useSubtitleFind({
        subtitles,
        dictionaryTracks: settings.dictionaryTracks,
        disableKeyEventsRef,
        hiddenRef,
        lastScrollTimestampRef,
        subtitleListRef,
        virtuosoRef,
        visibleRangeRef,
        setHighlightedJumpToSubtitleIndex,
    });

    // This effect should be scheduled only once as re-scheduling seems to cause performance issues.
    // Therefore all of the state it operates on is contained in refs.
    useEffect(() => {
        const update = () => {
            const clock = clockRef.current;
            const currentSubtitleIndexes: { [index: number]: boolean } = {};
            const timestamp = clock.time(lengthRef.current);

            let slice = subtitleCollectionRef.current.subtitlesAt(timestamp);
            const showing = slice.showing.length === 0 ? (slice.lastShown ?? []) : slice.showing;
            let smallestIndex: number | undefined;

            for (const s of showing) {
                currentSubtitleIndexes[s.index] = true;

                if (smallestIndex === undefined || s.index < smallestIndex) {
                    smallestIndex = s.index;
                }
            }

            if (!keysAreEqual(currentSubtitleIndexes, highlightedSubtitleIndexesRef.current)) {
                highlightedSubtitleIndexesRef.current = currentSubtitleIndexes;
                setCurrentSubtitleIndexes(currentSubtitleIndexes);
                onSubtitlesHighlightedRef.current?.(showing);

                if (smallestIndex !== undefined) {
                    const allowScroll = !hiddenRef.current && Date.now() - lastScrollTimestampRef.current > 5000;

                    if (allowScroll) {
                        virtuosoRef.current?.scrollToIndex({
                            index: smallestIndex,
                            align: 'center',
                            behavior: 'smooth',
                        });
                    }
                }
            }

            if (slice.startedShowing !== undefined) {
                autoPauseContextRef.current?.startedShowing(slice.startedShowing);
            }

            const duration = mediaDurationRef.current || lengthRef.current;
            autoPauseContextRef.current?.observeEnd(Math.min(timestamp, duration), duration, (start, end) =>
                subtitleCollectionRef.current
                    .subtitlesIn(start, end)
                    .filter((subtitle) => isTrackSeekable(settingsRef.current.seekableTracks, subtitle.track))
            );

            requestAnimationRef.current = requestAnimationFrame(update);
        };

        requestAnimationRef.current = requestAnimationFrame(update);

        return () => {
            if (requestAnimationRef.current !== undefined) {
                cancelAnimationFrame(requestAnimationRef.current);
            }
        };
    }, []);

    const scrollToCurrentSubtitle = useCallback(() => {
        const indexes = Object.keys(highlightedSubtitleIndexesRef.current);
        if (indexes.length === 0) return;
        virtuosoRef.current?.scrollToIndex({
            index: Number(indexes[0]),
            align: 'center',
            behavior: 'smooth',
        });
    }, []);

    useEffect(() => {
        if (hidden) {
            return;
        }

        function scrollIfVisible() {
            if (document.visibilityState === 'visible') {
                scrollToCurrentSubtitle();
            }
        }

        document.addEventListener('visibilitychange', scrollIfVisible);

        return () => document.removeEventListener('visibilitychange', scrollIfVisible);
    }, [hidden, scrollToCurrentSubtitle]);

    useEffect(() => {
        if (!hidden) {
            scrollToCurrentSubtitle();
        }
    }, [hidden, scrollToCurrentSubtitle]);

    useEffect(() => {
        if (hiddenRef.current || !subtitleListRef.current?.length) return;
        virtuosoRef.current?.scrollToIndex({
            index: 0,
            align: 'center',
            behavior: 'smooth',
        });
    }, [lastJumpToTopTimestamp]);

    useEffect(() => {
        return keyBinder.bindAdjustOffset(
            (event, offset) => {
                event.preventDefault();
                event.stopPropagation();
                onOffsetChange(offset);
            },
            () => disableKeyEvents,
            () => subtitles
        );
    }, [keyBinder, onOffsetChange, disableKeyEvents, subtitles]);

    useEffect(() => {
        return keyBinder.bindResetOffet(
            (event) => {
                event.preventDefault();
                event.stopPropagation();
                onOffsetChange(0);
            },
            () => disableKeyEvents
        );
    }, [keyBinder, onOffsetChange, disableKeyEvents]);

    useEffect(() => {
        return keyBinder.bindOffsetToSubtitle(
            (event, offset) => {
                event.preventDefault();
                event.stopPropagation();
                onOffsetChange(offset);
            },
            () => disableKeyEvents,
            () => clock.time(length),
            () => subtitles,
            () => settings.seekableTracks
        );
    }, [keyBinder, onOffsetChange, disableKeyEvents, clock, subtitles, length, settings.seekableTracks]);

    useEffect(() => {
        return keyBinder.bindSeekToSubtitle(
            (event, subtitle) => {
                event.preventDefault();
                event.stopPropagation();
                onSeek(subtitle.start, clock.running ?? false);
            },
            () => disableKeyEvents,
            () => clock.time(length),
            () => subtitles,
            () => settingsRef.current.seekableTracks
        );
    }, [keyBinder, onSeek, subtitles, disableKeyEvents, clock, length]);

    useEffect(() => {
        return keyBinder.bindSeekToBeginningOfCurrentSubtitle(
            (event, subtitle) => {
                event.preventDefault();
                event.stopPropagation();
                const start = autoPauseContextRef.current?.repeatStart(subtitle) ?? sentenceStart(subtitle.start);
                onSeek(start, settings.alwaysPlayOnSubtitleRepeat || clock.running);
            },
            () => disableKeyEvents,
            () => clock.time(length),
            () => subtitles,
            () => settingsRef.current.seekableTracks
        );
    }, [keyBinder, onSeek, subtitles, disableKeyEvents, clock, length, settings.alwaysPlayOnSubtitleRepeat]);

    useEffect(() => {
        return keyBinder.bindSeekBackwardOrForward(
            (event, forward) => {
                event.stopPropagation();
                event.preventDefault();
                if (forward) {
                    onSeek(Math.min(length, clock.time(length) + settings.seekDuration * 1000), clock.running);
                } else {
                    onSeek(Math.max(0, clock.time(length) - settings.seekDuration * 1000), clock.running);
                }
            },
            () => disableKeyEvents
        );
    }, [keyBinder, clock, length, disableKeyEvents, settings.seekDuration, onSeek]);

    useEffect(() => {
        if (!jumpToSubtitle || !subtitles) {
            return;
        }

        let jumpToIndex = -1;
        let i = 0;
        for (const s of subtitles) {
            if (s.originalStart === jumpToSubtitle.originalStart && jumpToSubtitle.text.includes(s.text)) {
                jumpToIndex = i;
                break;
            }
            ++i;
        }

        const target = jumpToIndex !== -1 ? subtitles[jumpToIndex] : jumpToSubtitle;
        onSeek(target.start, clock.running);
        onJumpToSubtitleHandled?.();

        if (!hiddenRef.current && jumpToIndex !== -1) {
            virtuosoRef.current?.scrollToIndex({
                index: jumpToIndex,
                align: 'center',
                behavior: 'smooth',
            });
            setHighlightedJumpToSubtitleIndex(jumpToIndex);
            setTimeout(() => setHighlightedJumpToSubtitleIndex(undefined), 1000);
        }
    }, [jumpToSubtitle, subtitles, onSeek, onJumpToSubtitleHandled, clock]);
    return {
        highlightedSubtitleIndexesRef,
        subtitleListRef,
        onSeekRef,
        clockRef,
        settingsRef,
        scrollToCurrentSubtitle,
        setSelectedSubtitleIndexes,
        scrollerElementRef,
        selectedSubtitleIndexes,
        richTextWindowRef,
        highlightedJumpToSubtitleIndex,
        currentSubtitleIndexes,
        lastScrollTimestampRef,
        classes,
        t,
        virtuosoRef,
        handleScrollerRef,
        handleRangeChanged,
        find,
    };
}
