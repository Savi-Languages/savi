import React from 'react';
import { makeStyles } from '@mui/styles';
import type { Theme } from '@mui/material';
import { ContextProp, ItemProps, ScrollerProps, TableBodyProps, TableComponents, TableProps } from 'react-virtuoso';
import { ScreenLocation } from '../../hooks/use-dragging';
import { useTranslation } from 'react-i18next';
import { IndexedSubtitleModel } from '@/lib';
import { DictionaryTrack, TokenAnnotationConfig, tokenAnnotationStyleValues } from '@/lib/settings';
import { RichTextWindow, RenderedRichText, renderRichTextForSubtitle } from '@/lib/subtitle-annotations';
import SubtitleTextImage from '@/ui/components/SubtitleTextImage';
import NoteAddIcon from '@mui/icons-material/NoteAdd';
import IconButton from '@mui/material/IconButton';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableRow from '@mui/material/TableRow';
import Tooltip from '@/ui/components/Tooltip';
import AnnotatedSubtitleText from '@/ui/components/AnnotatedSubtitleText';
import { hasSubtitleSelection } from '@/ui/components/AnnotatedSubtitleText';

const lineIntersects = (a1: number, b1: number, a2: number, b2: number) => {
    if (a1 === a2 || b1 === b2) {
        return true;
    }

    if (a1 < a2) {
        return b1 >= a2;
    }

    return b2 >= a1;
};

export const intersects = (startLocation: ScreenLocation, endLocation: ScreenLocation, element: HTMLElement) => {
    const selectionRect = {
        x: Math.min(startLocation.clientX, endLocation.clientX),
        y: Math.min(startLocation.clientY, endLocation.clientY),
        width: Math.abs(startLocation.clientX - endLocation.clientX),
        height: Math.abs(startLocation.clientY - endLocation.clientY),
    };
    const elementRect = element.getBoundingClientRect();
    return (
        lineIntersects(
            selectionRect.x,
            selectionRect.x + selectionRect.width,
            elementRect.x,
            elementRect.x + elementRect.width
        ) &&
        lineIntersects(
            selectionRect.y,
            selectionRect.y + selectionRect.height,
            elementRect.y,
            elementRect.y + elementRect.height
        )
    );
};

const useSubtitleRowStyles = makeStyles<Theme>((theme) => ({
    subtitleRow: {
        '&:hover': {
            backgroundColor: theme.palette.action.hover,
        },
        minWidth: 250,
        '& td': { borderBottom: `1px solid ${theme.palette.divider}` },
    },
    selectedSubtitleRow: {
        minWidth: 250,
        '& td': {
            borderColor: theme.palette.divider,
        },
        animation: `$select-subtitle-row 300ms ${theme.transitions.easing.easeInOut} forwards`,
    },
    '@keyframes select-subtitle-row': {
        '100%': {
            backgroundColor: theme.palette.action.selected,
            boxShadow: `inset 3px 0 ${theme.palette.primary.main}`,
        },
    },
    unselectedSubtitleRow: {
        minWidth: 250,
        animation: `$unselect-subtitle-row 300ms ${theme.transitions.easing.easeInOut} forwards`,
    },
    '@keyframes unselect-subtitle-row': {
        '100%': {
            filter: 'brightness(.7)',
            backgroundColor: theme.palette.action.disabledBackground,
        },
    },
    subtitle: {
        fontSize: 20,
        lineHeight: 1.7,
        padding: '18px 0 18px 18px',
        width: '100%',
        overflowWrap: 'anywhere',
        whiteSpace: 'pre-wrap',
    },
    compressedSubtitle: {
        fontSize: 17,
        lineHeight: 1.65,
        padding: '16px 0 16px 16px',
        width: '100%',
        overflowWrap: 'anywhere',
        whiteSpace: 'pre-wrap',
    },
    disabledSubtitle: {
        color: 'transparent',
        backgroundColor: theme.palette.action.disabledBackground,
        borderRadius: 5,
    },
    unselectableSubtitle: {
        userSelect: 'none',
    },
    timestamp: {
        fontSize: 11,
        fontVariantNumeric: 'tabular-nums',
        color: theme.palette.text.secondary,
        textAlign: 'right',
        paddingRight: 15,
        paddingLeft: 5,
        userSelect: 'none',
    },
    copyButton: {
        textAlign: 'right',
        padding: 0,
    },
}));

export interface DisplaySubtitleModel extends IndexedSubtitleModel {
    displayTime: string;
}

enum SelectionState {
    insideSelection = 1,
    outsideSelection = 2,
}

export interface SubtitleRowContext {
    compressed: boolean;
    showCopyButton: boolean;
    disabledSubtitleTracks: { [track: number]: boolean };
    dictionaryTracks: DictionaryTrack[];
    richTextWindowRef: React.RefObject<RichTextWindow>;
    selectedSubtitleIndexes?: boolean[];
    highlightedJumpToSubtitleIndex?: number;
    currentSubtitleIndexes: { [index: number]: boolean };
    onClickSubtitle: (index: number) => void;
    onCopySubtitle: (event: React.MouseEvent<HTMLButtonElement, MouseEvent>, index: number) => void;
    onMouseOver: (e: React.MouseEvent) => void;
    onMouseOut: (e: React.MouseEvent) => void;
    lastScrollTimestampRef: React.MutableRefObject<number>;
}

const selectionStateForIndex = (
    index: number,
    selectedSubtitleIndexes: boolean[] | undefined,
    highlightedJumpToSubtitleIndex: number | undefined
): SelectionState | undefined => {
    let selectionState: SelectionState | undefined;
    if (selectedSubtitleIndexes !== undefined) {
        selectionState = selectedSubtitleIndexes[index]
            ? SelectionState.insideSelection
            : SelectionState.outsideSelection;
    }
    if (highlightedJumpToSubtitleIndex !== undefined) {
        selectionState =
            highlightedJumpToSubtitleIndex === index ? SelectionState.insideSelection : SelectionState.outsideSelection;
    }
    return selectionState;
};

const SubtitleScroller = React.forwardRef<HTMLDivElement, ScrollerProps & ContextProp<SubtitleRowContext>>(
    function SubtitleScroller({ style, context, ...rest }, ref) {
        return (
            <div
                {...rest}
                ref={ref}
                style={{ ...style, overflowX: 'auto' }}
                onWheel={() => {
                    context.lastScrollTimestampRef.current = Date.now();
                }}
            />
        );
    }
);

const SubtitleTable = ({ context, children, ...rest }: TableProps & ContextProp<SubtitleRowContext>) => (
    <Table {...rest}>
        {children}
        {/* Trailing spacer so the last row clears the controls. */}
        <tbody aria-hidden="true">
            <tr>
                <td style={{ height: 75, border: 0, padding: 0 }} />
            </tr>
        </tbody>
    </Table>
);

const SubtitleTableBody = React.forwardRef<HTMLTableSectionElement, TableBodyProps & ContextProp<SubtitleRowContext>>(
    function SubtitleTableBody({ context, ...rest }, ref) {
        return <TableBody {...rest} ref={ref} />;
    }
);

const SubtitleTableRow = ({
    item,
    context,
    ...props
}: ItemProps<DisplaySubtitleModel> & ContextProp<SubtitleRowContext>) => {
    const classes = useSubtitleRowStyles();
    const index = props['data-item-index'];
    const selectionState = selectionStateForIndex(
        index,
        context.selectedSubtitleIndexes,
        context.highlightedJumpToSubtitleIndex
    );

    let rowClassName: string;
    if (selectionState === undefined) {
        rowClassName = classes.subtitleRow;
    } else if (selectionState === SelectionState.insideSelection) {
        rowClassName = classes.selectedSubtitleRow;
    } else {
        rowClassName = classes.unselectedSubtitleRow;
    }

    return (
        <TableRow
            {...props}
            className={rowClassName}
            selected={!!context.currentSubtitleIndexes[index]}
            onClick={(event) => {
                if (hasSubtitleSelection(event.currentTarget)) return;
                context.onClickSubtitle(index);
            }}
        />
    );
};

interface SubtitleRowCellsProps {
    index: number;
    subtitle: DisplaySubtitleModel;
    selectionState: SelectionState | undefined;
    disabled: boolean;
    compressed: boolean;
    showCopyButton: boolean;
    tokenAnnotationConfig?: TokenAnnotationConfig;
    rendered?: RenderedRichText;
    onCopySubtitle: (event: React.MouseEvent<HTMLButtonElement, MouseEvent>, index: number) => void;
    onMouseOver: (e: React.MouseEvent) => void;
    onMouseOut: (e: React.MouseEvent) => void;
}

// Memoized so that frequently-changing context state does not re-render the row content.
const SubtitleRowCells = React.memo(function SubtitleRowCells({
    index,
    subtitle,
    selectionState,
    disabled,
    compressed,
    showCopyButton,
    tokenAnnotationConfig,
    rendered,
    onCopySubtitle,
    onMouseOver,
    onMouseOut,
}: SubtitleRowCellsProps) {
    const classes = useSubtitleRowStyles();
    const { t } = useTranslation();
    if (subtitle.start < 0 || subtitle.end < 0) return null;
    const className = `${compressed ? classes.compressedSubtitle : classes.subtitle} asb-subtitles`.trim();
    const disabledClassName = disabled ? classes.disabledSubtitle : '';
    const content = subtitle.textImage ? (
        <SubtitleTextImage availableWidth={window.screen.availWidth / 2} subtitle={subtitle} scale={1} />
    ) : (
        <AnnotatedSubtitleText
            className={disabledClassName}
            text={subtitle.text}
            {...rendered}
            data-track={subtitle.track}
            style={tokenAnnotationStyleValues(tokenAnnotationConfig) as React.CSSProperties}
            onMouseOver={onMouseOver}
            onMouseOut={onMouseOut}
        />
    );

    return (
        <>
            {selectionState === undefined ? (
                <Tooltip
                    disabled={!showCopyButton}
                    enterDelay={1500}
                    enterNextDelay={1500}
                    title={t('subtitlePlayer.multiSubtitleSelectHelp')!}
                    placement="top"
                >
                    <TableCell className={className}>{content}</TableCell>
                </Tooltip>
            ) : (
                <TableCell className={className}>{content}</TableCell>
            )}
            {showCopyButton && (
                <TableCell className={classes.copyButton}>
                    <IconButton
                        aria-label={t('action.mineSubtitle')}
                        disabled={selectionState !== undefined}
                        onClick={(e) => onCopySubtitle(e, index)}
                    >
                        <NoteAddIcon fontSize={compressed ? 'small' : 'medium'} />
                    </IconButton>
                </TableCell>
            )}
            <TableCell className={classes.timestamp}>
                <div>
                    <span style={{ display: 'none' }}>.</span>
                    {`\n${subtitle.displayTime}\n`}
                    <span style={{ display: 'none' }}>.</span>
                </div>
            </TableCell>
        </>
    );
});

export const renderSubtitleRow = (index: number, subtitle: DisplaySubtitleModel, context: SubtitleRowContext) => (
    <SubtitleRowCells
        index={index}
        subtitle={subtitle}
        selectionState={selectionStateForIndex(
            index,
            context.selectedSubtitleIndexes,
            context.highlightedJumpToSubtitleIndex
        )}
        disabled={!!context.disabledSubtitleTracks[subtitle.track]}
        compressed={context.compressed}
        showCopyButton={context.showCopyButton}
        tokenAnnotationConfig={context.dictionaryTracks[subtitle.track]?.dictionaryTokenAnnotationConfig.subtitlePlayer}
        rendered={renderRichTextForSubtitle(
            context.richTextWindowRef.current,
            subtitle,
            'subtitlePlayer',
            context.dictionaryTracks
        )}
        onCopySubtitle={context.onCopySubtitle}
        onMouseOver={context.onMouseOver}
        onMouseOut={context.onMouseOut}
    />
);

export const computeSubtitleItemKey = (_index: number, subtitle: DisplaySubtitleModel) => subtitle.index;

export const subtitleTableComponents: TableComponents<DisplaySubtitleModel, SubtitleRowContext> = {
    Scroller: SubtitleScroller,
    Table: SubtitleTable,
    TableBody: SubtitleTableBody,
    TableRow: SubtitleTableRow,
};
