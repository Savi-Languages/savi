import React from 'react';
import { useCallback, useEffect, useMemo, useRef, ReactNode } from 'react';
import { TableVirtuoso } from 'react-virtuoso';
import { useResize } from '../hooks/use-resize';
import { useDragging } from '../hooks/use-dragging';
import { PostMineAction, SubtitleModel } from '@/lib';
import { surroundingSubtitlesAroundInterval } from '@/lib/util';
import Paper from '@mui/material/Paper';
import Typography from '@mui/material/Typography';
import { clampSubtitlePlayerWidth } from './video-subtitle-split';
import {
    intersects,
    type SubtitleRowContext,
    subtitleTableComponents,
    renderSubtitleRow,
    computeSubtitleItemKey,
} from './subtitles/rows';
import { SubtitleFindBar, ResizeHandle } from './subtitles/FindBar';
import type { SubtitlePlayerProps } from './subtitles/layout';
import { useSubtitleTracking } from './subtitles/useSubtitleTracking';
import { useSubtitleActions } from './subtitles/useSubtitleActions';
import './subtitles.css';

export { type DisplaySubtitleModel } from './subtitles/rows';

let lastKnownWidth: number | undefined;
export const minSubtitlePlayerWidth = 200;
const calculateInitialWidth = () => lastKnownWidth ?? Math.max(350, 0.25 * window.innerWidth);

export default function SubtitlePlayer(props: SubtitlePlayerProps) {
    const {
        onCopy,
        onMouseOver,
        onMouseOut,
        onResizeStart,
        onResizeEnd,
        subtitles,
        compressed,
        resizable,
        showCopyButton,
        loading,
        displayHelp,
        disableKeyEvents,
        disabledSubtitleTracks,
        settings,
        maxResizeWidth,
        initialWidth,
    } = props;
    const subtitleTracking = useSubtitleTracking(props);
    const {
        subtitleListRef,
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
    } = subtitleTracking;
    const subtitleActions = useSubtitleActions(props, subtitleTracking);
    const { calculateSurroundingSubtitlesForIndex, handleClick } = subtitleActions;

    // Avoid re-rendering the entire subtitle table by having handleCopy operate on refs
    const calculateSurroundingSubtitlesForIndexRef = useRef(calculateSurroundingSubtitlesForIndex);
    calculateSurroundingSubtitlesForIndexRef.current = calculateSurroundingSubtitlesForIndex;
    const onCopyRef = useRef(onCopy);
    onCopyRef.current = onCopy;

    const handleCopy = useCallback((e: React.MouseEvent<HTMLButtonElement, MouseEvent>, index: number) => {
        e.preventDefault();
        e.stopPropagation();

        const currentSubtitles = subtitleListRef.current;
        if (!currentSubtitles) {
            return;
        }

        onCopyRef.current(
            currentSubtitles[index],
            calculateSurroundingSubtitlesForIndexRef.current(index),
            settingsRef.current.clickToMineDefaultAction,
            true
        );
    }, []);

    const { width, setWidth, enableResize, isResizing } = useResize({
        initialWidth: calculateInitialWidth,
        minWidth: minSubtitlePlayerWidth,
        maxWidth: maxResizeWidth,
        onResizeStart,
        onResizeEnd,
    });

    useEffect(() => {
        if (!resizable || initialWidth === undefined || maxResizeWidth < minSubtitlePlayerWidth) {
            return;
        }

        const clampedInitialWidth = clampSubtitlePlayerWidth(initialWidth, minSubtitlePlayerWidth, maxResizeWidth);
        setWidth(clampedInitialWidth);
    }, [resizable, initialWidth, maxResizeWidth, setWidth]);

    // Scroll to selected subtitle when layout changes
    useEffect(() => {
        // Small delay to allow layout to settle
        const timer = setTimeout(() => {
            scrollToCurrentSubtitle();
        }, 50);
        return () => clearTimeout(timer);
    }, [width, scrollToCurrentSubtitle]);

    useEffect(() => {
        lastKnownWidth = width;
    }, [width, maxResizeWidth]);

    const { dragging, draggingStartLocation, draggingCurrentLocation } = useDragging({ holdToDragMs: 750 });

    useEffect(() => {
        if (
            !dragging ||
            !draggingStartLocation ||
            !draggingCurrentLocation ||
            isResizing ||
            !showCopyButton ||
            disableKeyEvents
        ) {
            setSelectedSubtitleIndexes(undefined);
            return;
        }

        const subtitleCount = subtitleListRef.current?.length ?? 0;
        const selected = new Array<boolean>(subtitleCount).fill(false);
        const scroller = scrollerElementRef.current;
        if (scroller) {
            for (const row of scroller.querySelectorAll<HTMLElement>('tr[data-item-index]')) {
                const rowIndex = Number(row.getAttribute('data-item-index'));
                if (Number.isNaN(rowIndex)) continue;
                if (rowIndex >= subtitleCount) continue;
                if (!intersects(draggingStartLocation, draggingCurrentLocation, row)) continue;
                selected[rowIndex] = true;
            }
        }

        setSelectedSubtitleIndexes(selected);
    }, [dragging, draggingStartLocation, draggingCurrentLocation, isResizing, showCopyButton, disableKeyEvents]);

    useEffect(() => {
        if (
            subtitles !== undefined &&
            !dragging &&
            selectedSubtitleIndexes !== undefined &&
            selectedSubtitleIndexes.length > 0
        ) {
            const selectedSubtitles = selectedSubtitleIndexes
                .map((selected, index) => (selected ? subtitles[index] : undefined))
                .filter((s) => s !== undefined)
                .filter((s) => !disabledSubtitleTracks[s!.track]) as SubtitleModel[];

            if (selectedSubtitles.length > 0) {
                const startTimestamp = Math.min(...selectedSubtitles.map((s) => s.start));
                const endTimestamp = Math.max(...selectedSubtitles.map((s) => s.end));
                const { surroundingSubtitles } = surroundingSubtitlesAroundInterval(
                    subtitles,
                    startTimestamp,
                    endTimestamp,
                    settings.surroundingSubtitlesCountRadius,
                    settings.surroundingSubtitlesTimeRadius
                );

                if (surroundingSubtitles) {
                    const mergedSubtitle = {
                        text: selectedSubtitles.map((s) => s.text).join('\n'),
                        start: startTimestamp,
                        end: endTimestamp,
                        originalStart: Math.min(...selectedSubtitles.map((s) => s.originalStart)),
                        originalEnd: Math.max(...selectedSubtitles.map((s) => s.originalEnd)),
                        track: 0,
                    };
                    onCopy(mergedSubtitle, surroundingSubtitles, PostMineAction.showAnkiDialog, true);
                }
            }
        }
    }, [
        dragging,
        disabledSubtitleTracks,
        selectedSubtitleIndexes,
        subtitles,
        settings.surroundingSubtitlesCountRadius,
        settings.surroundingSubtitlesTimeRadius,
        onCopy,
    ]);

    const rowContext = useMemo<SubtitleRowContext>(
        () => ({
            compressed,
            showCopyButton,
            disabledSubtitleTracks,
            dictionaryTracks: settings.dictionaryTracks,
            richTextWindowRef,
            selectedSubtitleIndexes,
            highlightedJumpToSubtitleIndex,
            currentSubtitleIndexes,
            onClickSubtitle: handleClick,
            onCopySubtitle: handleCopy,
            onMouseOver,
            onMouseOut,
            lastScrollTimestampRef,
        }),
        [
            compressed,
            showCopyButton,
            disabledSubtitleTracks,
            settings.dictionaryTracks,
            selectedSubtitleIndexes,
            highlightedJumpToSubtitleIndex,
            currentSubtitleIndexes,
            handleClick,
            handleCopy,
            onMouseOver,
            onMouseOut,
        ]
    );

    let subtitleContent: ReactNode | null = null;

    if (!subtitles || subtitles.length === 0) {
        if (!loading && displayHelp) {
            subtitleContent = (
                <div className={classes.noSubtitles}>
                    <Typography variant="h6">{displayHelp}</Typography>
                </div>
            );
        } else if (subtitles && subtitles.length === 0) {
            subtitleContent = (
                <div className={classes.noSubtitles}>
                    <Typography variant="h6">{t('landing.noSubtitles')}</Typography>
                </div>
            );
        }
    } else {
        subtitleContent = (
            <TableVirtuoso
                ref={virtuosoRef}
                scrollerRef={handleScrollerRef}
                data={subtitles}
                context={rowContext}
                components={subtitleTableComponents}
                itemContent={renderSubtitleRow}
                computeItemKey={computeSubtitleItemKey}
                rangeChanged={handleRangeChanged}
                style={{ height: '100%' }}
            />
        );
    }

    return (
        <Paper
            square
            className={`${classes.container} asbplayer-token-container`}
            tabIndex={-1}
            style={{
                width: resizable ? width : 'auto',
                userSelect: isResizing || dragging ? 'none' : undefined,
            }}
        >
            {find.open && (
                <SubtitleFindBar
                    inputRef={find.inputRef}
                    query={find.query}
                    placeholder={t('action.findPlaceholder')}
                    resultsLabel={find.resultsLabel}
                    hasMatches={find.matches.length > 0}
                    onQueryChange={find.setQuery}
                    onNext={find.next}
                    onPrevious={find.previous}
                    onClose={find.close}
                />
            )}
            {subtitleContent}
            {resizable && (
                <ResizeHandle isResizing={isResizing} onMouseDown={enableResize} onTouchStart={enableResize} />
            )}
        </Paper>
    );
}
