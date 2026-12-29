import {
    clampPercent,
    countPercentOccurrencesDisplay,
    DictionaryStatisticsFrequencyBucket,
    DictionaryStatisticsFrequencyBucketStatusCounts,
    dictionaryStatisticsComprehensionBands,
    DictionaryStatisticsTrackSnapshot,
    DictionaryStatisticsSentenceComprehensionPoint,
    sentenceComprehensionPointLabel,
    sentenceComprehensionXAxisLabels,
} from '@/lib/dictionary-statistics';
import { TokenStatus } from '@/lib/settings';
import { type MouseEvent, type ReactNode, useCallback } from 'react';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import Tooltip from '@mui/material/Tooltip';
import { timeDurationDisplay } from '@/lib/util/util';

export const statusOrder: TokenStatus[] = [
    TokenStatus.MATURE,
    TokenStatus.YOUNG,
    TokenStatus.GRADUATED,
    TokenStatus.LEARNING,
    TokenStatus.UNKNOWN,
    TokenStatus.UNCOLLECTED,
];

const distributionBarHeight = 6;
const sentenceComprehensionGraphHeight = 120;
const sentenceComprehensionGraphTicks = Array.from({ length: 11 }, (_, index) => 100 - index * 10);

export function ComprehensionScale({ value }: { value: number }) {
    const clampedValue = clampPercent(value);
    return (
        <Box>
            <Box sx={{ position: 'relative', pt: 0.5 }}>
                <Box
                    sx={{
                        display: 'flex',
                        height: 28,
                        overflow: 'hidden',
                        borderRadius: 2,
                    }}
                >
                    {dictionaryStatisticsComprehensionBands.map((band) => (
                        <Box
                            key={band.label}
                            sx={{
                                width: `${band.max - band.min}%`,
                                backgroundColor: band.color,
                                textAlign: 'center',
                                alignItems: 'center',
                                height: '100%',
                            }}
                        >
                            <Typography variant="caption" sx={{ color: 'inherit', fontSize: 10, lineHeight: 1 }}>
                                {band.label}
                            </Typography>
                        </Box>
                    ))}
                </Box>
                <Box
                    sx={{
                        position: 'absolute',
                        top: 0,
                        bottom: -3,
                        left: `${clampedValue}%`,
                        width: 3,
                        transform: 'translateX(-50%)',
                        backgroundColor: 'text.primary',
                    }}
                />
            </Box>
        </Box>
    );
}

export function DistributionRow({
    label,
    count,
    total,
    occurrences,
    children,
}: {
    label: string;
    count: number;
    total: number;
    occurrences: number;
    children: ReactNode;
}) {
    return (
        <Box sx={{ mb: 1 }}>
            <Box sx={{ display: 'flex', justifyContent: 'space-between', mb: 0.5 }}>
                <Typography variant="body2">{label}</Typography>
                <Typography variant="body2" color="text.secondary">
                    {countPercentOccurrencesDisplay(count, total, occurrences)}
                </Typography>
            </Box>
            {children}
        </Box>
    );
}

export function FrequencyBucketRows({
    buckets,
    hideEmpty,
    totalConsideredCount,
    statusColors,
    statusLabels,
}: {
    buckets: DictionaryStatisticsFrequencyBucket[];
    hideEmpty?: boolean;
    totalConsideredCount: number;
    statusColors: DictionaryStatisticsTrackSnapshot['statusColors'];
    statusLabels: Record<TokenStatus, string>;
}) {
    const displayedBuckets = hideEmpty ? buckets.filter((bucket) => bucket.count > 0) : buckets;
    return displayedBuckets.map((bucket) => (
        <DistributionRow
            key={bucket.label}
            label={bucket.label === 'Unknown' ? statusLabels[TokenStatus.UNKNOWN] : bucket.label}
            count={bucket.count}
            total={totalConsideredCount}
            occurrences={bucket.numOccurrences}
        >
            <FrequencyDistributionBar
                totalPercent={bucket.percent}
                count={bucket.count}
                statusCounts={bucket.statusCounts}
                statusColors={statusColors}
                statusLabels={statusLabels}
                totalConsideredCount={totalConsideredCount}
            />
        </DistributionRow>
    ));
}

function FrequencyDistributionBar({
    totalPercent,
    count,
    statusCounts,
    statusColors,
    statusLabels,
    totalConsideredCount,
}: {
    totalPercent: number;
    count: number;
    statusCounts: DictionaryStatisticsFrequencyBucketStatusCounts;
    statusColors: DictionaryStatisticsTrackSnapshot['statusColors'];
    statusLabels: Record<TokenStatus, string>;
    totalConsideredCount: number;
}) {
    const clampedTotalPercent = clampPercent(totalPercent);
    return (
        <Box
            sx={{
                position: 'relative',
                height: distributionBarHeight,
                overflow: 'hidden',
                borderRadius: 999,
                backgroundColor: 'grey.700',
            }}
        >
            {clampedTotalPercent > 0 && (
                <Box
                    sx={{
                        position: 'absolute',
                        inset: 0,
                        width: `${clampedTotalPercent}%`,
                        display: 'flex',
                        overflow: 'hidden',
                    }}
                >
                    {statusOrder.map((status) => {
                        const statusCount = statusCounts.get(status)!;
                        if (statusCount.numUnique <= 0 || count <= 0) return null;
                        return (
                            <Tooltip
                                key={status}
                                placement="top"
                                title={`${statusLabels[status]}: ${countPercentOccurrencesDisplay(
                                    statusCount.numUnique,
                                    totalConsideredCount,
                                    statusCount.numOccurrences
                                )}`}
                            >
                                <Box
                                    sx={{
                                        width: `${(statusCount.numUnique / count) * 100}%`,
                                        backgroundColor: statusColors[status],
                                    }}
                                />
                            </Tooltip>
                        );
                    })}
                </Box>
            )}
        </Box>
    );
}

export function StatusDistributionBar({ value, color }: { value: number; color: string }) {
    const clampedValue = clampPercent(value);
    return (
        <Box
            sx={{
                position: 'relative',
                height: distributionBarHeight,
                overflow: 'hidden',
                borderRadius: 999,
                backgroundColor: 'grey.700',
            }}
        >
            <Box
                sx={{
                    position: 'absolute',
                    inset: 0,
                    width: `${clampedValue}%`,
                    backgroundColor: color,
                }}
            />
        </Box>
    );
}

export function SentenceComprehensionGraph({
    points,
    onOpenSentenceDetails,
}: {
    points: DictionaryStatisticsSentenceComprehensionPoint[];
    onOpenSentenceDetails: (point: DictionaryStatisticsSentenceComprehensionPoint) => void;
}) {
    const handleChartClick = useCallback(
        (event: MouseEvent<SVGSVGElement>) => {
            if (!points.length) return;

            const bounds = event.currentTarget.getBoundingClientRect();
            if (bounds.width <= 0) return;

            const clampedOffsetX = Math.max(0, Math.min(event.clientX - bounds.left, bounds.width));
            const index = Math.min(points.length - 1, Math.floor((clampedOffsetX / bounds.width) * points.length));
            onOpenSentenceDetails(points[index]);
        },
        [onOpenSentenceDetails, points]
    );

    const maximumSentenceStart = points.length ? points[points.length - 1].sentence.start : 0;
    const xAxisLabels = sentenceComprehensionXAxisLabels(points);

    return (
        <Box sx={{ display: 'flex', gap: 1, mt: 0.5 }}>
            <Box
                sx={{
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'flex-end',
                    justifyContent: 'space-between',
                    height: sentenceComprehensionGraphHeight,
                    pt: 0.75,
                }}
            >
                {sentenceComprehensionGraphTicks.map((tick) => (
                    <Typography key={tick} variant="caption" color="text.secondary" sx={{ lineHeight: 1 }}>
                        {tick}%
                    </Typography>
                ))}
            </Box>
            <Box sx={{ flex: 1, minWidth: 0, pb: 0.5 }}>
                <Box
                    sx={{
                        position: 'relative',
                        width: '100%',
                        height: sentenceComprehensionGraphHeight + 28,
                    }}
                >
                    <Box
                        sx={{
                            position: 'absolute',
                            left: 6,
                            right: 6,
                            top: 6,
                            bottom: 22,
                        }}
                    >
                        <Box
                            component="svg"
                            viewBox={`0 0 ${Math.max(points.length, 1)} ${sentenceComprehensionGraphHeight}`}
                            preserveAspectRatio="none"
                            onClick={handleChartClick}
                            sx={{
                                display: 'block',
                                width: '100%',
                                height: '100%',
                                color: 'primary.main',
                                cursor: points.length ? 'pointer' : 'default',
                            }}
                        >
                            {sentenceComprehensionGraphTicks
                                .filter((tick) => tick > 0 && tick < 100)
                                .map((tick) => (
                                    <line
                                        key={tick}
                                        x1={0}
                                        x2={Math.max(points.length, 1)}
                                        y1={
                                            sentenceComprehensionGraphHeight -
                                            (tick / 100) * sentenceComprehensionGraphHeight
                                        }
                                        y2={
                                            sentenceComprehensionGraphHeight -
                                            (tick / 100) * sentenceComprehensionGraphHeight
                                        }
                                        stroke="rgba(127, 127, 127, 0.16)"
                                        strokeWidth={0.5}
                                        vectorEffect="non-scaling-stroke"
                                    />
                                ))}
                            {points.map((point, index) => {
                                const barHeight = Math.max(
                                    1,
                                    (clampPercent(point.comprehensionPercent) / 100) * sentenceComprehensionGraphHeight
                                );
                                return (
                                    <g key={point.sentence.index}>
                                        <title>
                                            {`${sentenceComprehensionPointLabel(point)} · ${timeDurationDisplay(
                                                point.sentence.start,
                                                maximumSentenceStart,
                                                true
                                            )}`}
                                        </title>
                                        <rect
                                            x={index}
                                            y={sentenceComprehensionGraphHeight - barHeight}
                                            width={1}
                                            height={barHeight}
                                            fill="currentColor"
                                            opacity={0.82}
                                            shapeRendering="crispEdges"
                                        />
                                    </g>
                                );
                            })}
                        </Box>
                    </Box>
                    <Box
                        sx={{
                            position: 'absolute',
                            left: 8,
                            right: 8,
                            bottom: 4,
                            height: 18,
                        }}
                    >
                        {xAxisLabels.map(({ value, position }) => (
                            <Typography
                                key={value}
                                variant="caption"
                                color="text.secondary"
                                sx={{
                                    position: 'absolute',
                                    left: `${position}%`,
                                    transform:
                                        position === 0
                                            ? 'none'
                                            : position === 100
                                              ? 'translateX(-100%)'
                                              : 'translateX(-50%)',
                                    lineHeight: 1,
                                    whiteSpace: 'nowrap',
                                }}
                            >
                                {value}
                            </Typography>
                        ))}
                    </Box>
                </Box>
            </Box>
        </Box>
    );
}
