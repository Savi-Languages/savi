import {
    averageDisplay,
    dictionaryStatisticsComprehensionBandForPercent,
    DictionaryStatisticsSentenceDialogBucket,
    DictionaryStatisticsSentenceBucketEntry,
    DictionaryStatisticsSentenceBuckets,
    percent,
    percentDisplay,
    statusSentenceBucketLabel,
} from '@/lib/dictionary-statistics';
import { type ReactNode, useCallback, useMemo } from 'react';
import Box from '@mui/material/Box';
import ButtonBase from '@mui/material/ButtonBase';
import Typography from '@mui/material/Typography';
import ChevronRightRoundedIcon from '@mui/icons-material/ChevronRightRounded';
import { StatRow, StatisticsInfoTooltip, StatisticsSectionSubHeading } from './presentation';

interface SentenceStatsPanelProps {
    title: string;
    infoLines?: string[];
    totalSentences: number;
    sentenceBuckets: DictionaryStatisticsSentenceBuckets;
    uncollectedLabel: string;
    unknownLabel: string;
    uniqueWordsPerSentenceLabel: string;
    uniqueWordsPerSentence: number;
    knownWordsPerSentenceLabel: string;
    knownWordsPerSentence: number;
    knownSentencesLabel: string;
    knownWordsCount: number;
    knownWordsLabel: string;
    knownWordsPercent: number;
    comprehensionLabel: string;
    comprehensionPercent: number;
    globalKnownLabel: string;
    globalKnownCount: number;
    onOpenSentenceBucketDetails: (bucket: DictionaryStatisticsSentenceDialogBucket) => void;
    headerEndAction?: ReactNode;
    headerAction?: ReactNode;
    extraStats?: ReactNode;
    hideStats?: boolean;
    sentenceFiltersPosition: 'top' | 'bottom';
    emptyMessage?: string;
}

export function SentenceStatsPanel({
    title,
    infoLines,
    totalSentences,
    sentenceBuckets,
    uncollectedLabel,
    unknownLabel,
    uniqueWordsPerSentenceLabel,
    uniqueWordsPerSentence,
    knownWordsPerSentenceLabel,
    knownWordsPerSentence,
    knownSentencesLabel,
    knownWordsCount,
    knownWordsLabel,
    knownWordsPercent,
    comprehensionLabel,
    comprehensionPercent,
    globalKnownLabel,
    globalKnownCount,
    headerEndAction,
    headerAction,
    extraStats,
    hideStats,
    sentenceFiltersPosition,
    emptyMessage,
    onOpenSentenceBucketDetails,
}: SentenceStatsPanelProps) {
    const uncollectedSentenceBuckets = useMemo(
        () =>
            sentenceBuckets.uncollected.map((bucket, groupIndex) => ({
                bucket: { kind: 'uncollected', groupIndex } as const,
                label: statusSentenceBucketLabel(bucket, uncollectedLabel),
                count: bucket.count,
                entries: bucket.entries,
            })),
        [sentenceBuckets, uncollectedLabel]
    );
    const unknownSentenceBuckets = useMemo(
        () =>
            sentenceBuckets.unknown.map((bucket, groupIndex) => ({
                bucket: { kind: 'unknown', groupIndex } as const,
                label: statusSentenceBucketLabel(bucket, unknownLabel),
                count: bucket.count,
                entries: bucket.entries,
            })),
        [sentenceBuckets, unknownLabel]
    );

    const renderSentenceBucketRow = useCallback(
        (
            bucket: DictionaryStatisticsSentenceDialogBucket,
            label: string,
            count: number,
            entries: DictionaryStatisticsSentenceBucketEntry[]
        ) => {
            const canOpen = entries.length > 0;

            return (
                <ButtonBase
                    disabled={!canOpen}
                    sx={{
                        width: '100%',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        borderRadius: 1,
                        px: 1,
                        py: 0.75,
                        border: '1px solid',
                        borderColor: 'divider',
                        color: canOpen ? 'text.primary' : 'text.disabled',
                        textAlign: 'left',
                        transition: (theme) => theme.transitions.create(['background-color', 'border-color']),
                        '&:hover': {
                            backgroundColor: 'action.hover',
                            borderColor: 'text.secondary',
                        },
                    }}
                    onClick={() => onOpenSentenceBucketDetails(bucket)}
                >
                    <StatRow
                        label={label}
                        value={`${count} · ${percentDisplay(percent(count, totalSentences))}`}
                        sx={{ width: '100%' }}
                        typographyVariant="body2"
                    />
                    {canOpen && (
                        <ChevronRightRoundedIcon sx={{ color: 'text.secondary', fontSize: 20, flexShrink: 0 }} />
                    )}
                </ButtonBase>
            );
        },
        [onOpenSentenceBucketDetails, totalSentences]
    );

    const comprehensionBand = dictionaryStatisticsComprehensionBandForPercent(comprehensionPercent);

    const sentenceFilterRows = (
        <>
            {renderSentenceBucketRow(
                { kind: 'allKnown' },
                knownSentencesLabel,
                sentenceBuckets.allKnown.count,
                sentenceBuckets.allKnown.entries
            )}
            {uncollectedSentenceBuckets.map(({ bucket, label, count, entries }, index) => (
                <Box key={label} sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
                    {renderSentenceBucketRow(bucket, label, count, entries)}
                    {unknownSentenceBuckets[index] !== undefined &&
                        renderSentenceBucketRow(
                            unknownSentenceBuckets[index].bucket,
                            unknownSentenceBuckets[index].label,
                            unknownSentenceBuckets[index].count,
                            unknownSentenceBuckets[index].entries
                        )}
                </Box>
            ))}
        </>
    );

    const statRows = (
        <>
            <StatRow
                label={comprehensionLabel}
                value={percentDisplay(comprehensionPercent)}
                valueSx={{ color: comprehensionBand.color, fontWeight: 600 }}
            />
            <StatRow label={knownWordsLabel} value={`${knownWordsCount} · ${percentDisplay(knownWordsPercent)}`} />
            <StatRow label={globalKnownLabel} value={`${globalKnownCount}`} />
            <StatRow label={uniqueWordsPerSentenceLabel} value={averageDisplay(uniqueWordsPerSentence)} />
            <StatRow label={knownWordsPerSentenceLabel} value={averageDisplay(knownWordsPerSentence)} />
        </>
    );

    return (
        <Box
            sx={{
                p: 1.5,
                borderRadius: 1,
                border: '1px solid',
                borderColor: 'divider',
                height: '100%',
            }}
        >
            <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1.5, height: '100%' }}>
                <Box
                    sx={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        gap: 1,
                        alignItems: 'flex-start',
                        flexWrap: 'wrap',
                    }}
                >
                    <Box sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.5, mb: 1 }}>
                        <StatisticsSectionSubHeading marginBottom={0}>{title}</StatisticsSectionSubHeading>
                        {infoLines !== undefined && <StatisticsInfoTooltip label={title} lines={infoLines} />}
                    </Box>
                    {headerEndAction && (
                        <Box sx={{ flex: { xs: '1 1 100%', sm: '0 0 132px' }, minWidth: 132 }}>{headerEndAction}</Box>
                    )}
                </Box>
                {headerAction && <Box>{headerAction}</Box>}
                {hideStats ? null : emptyMessage ? (
                    <Typography typography="body2" color="text.secondary">
                        {emptyMessage}
                    </Typography>
                ) : (
                    <>
                        {sentenceFiltersPosition === 'top' && sentenceFilterRows}
                        {statRows}
                        {extraStats}
                        {sentenceFiltersPosition === 'bottom' && sentenceFilterRows}
                    </>
                )}
            </Box>
        </Box>
    );
}
