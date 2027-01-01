import {
    dictionaryStatisticsComprehensionBandForPercent,
    DictionaryStatisticsTrackSnapshot,
    DictionaryStatisticsSentenceBuckets,
    percent,
    percentDisplay,
    DictionaryStatisticsSnapshot,
    DictionaryStatisticsRewatchProjection,
    processDictionaryStatisticsAnkiTrackSnapshot,
    processDictionaryStatisticsWaniKaniTrackSnapshot,
    selectedRewatchSnapshotForTrack,
    sentenceDialogBucketData,
} from '@/lib/dictionary-statistics';
import { TokenStatus } from '@/lib/settings';
import { useTranslation } from 'react-i18next';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import {
    ComprehensionScale,
    DistributionRow,
    FrequencyBucketRows,
    SentenceComprehensionGraph,
    StatusDistributionBar,
    statusOrder,
} from './charts';
import { StatisticsProgress, StatisticsSectionHeading, StatisticsSectionSubHeading } from './presentation';
import {
    AnkiStatisticsSection,
    ReviewStatisticsSource,
    ReviewStatisticsSourceSelector,
    WaniKaniStatisticsSection,
} from './reviewStatistics';
import {
    hasProjectedAnkiUnknownCards,
    KnowledgeStats,
    ProjectedProjectionControls,
    ProjectedRewatchSelect,
} from './rewatchProjection';
import TrackReview from '@/savi/watch-review/TrackReview';
import { SentenceStatsPanel } from './SentenceStatsPanel';
import type { SentenceDialogState } from './types';

const emptySentenceBuckets: DictionaryStatisticsSentenceBuckets = {
    allKnown: {
        count: 0,
        entries: [],
    },
    uncollected: [],
    unknown: [],
};

function TrackCount({ label, count, detail }: { label: string; count: number; detail?: string }) {
    return (
        <Box>
            <Typography variant="subtitle2">{label}</Typography>
            <Typography variant="h5">{count}</Typography>
            {detail !== undefined && <Typography color="text.secondary">{detail}</Typography>}
        </Box>
    );
}

export function TrackSnapshot({
    cloudUrl,
    trackSnapshot,
    statisticsSnapshot,
    selectedRewatchesByTrack,
    rewatchProjection,
    onSelectedRewatchChanged,
    onRewatchProjectionChanged,
    onSentenceDialogState,
}: {
    cloudUrl: string;
    trackSnapshot: DictionaryStatisticsTrackSnapshot;
    statisticsSnapshot: DictionaryStatisticsSnapshot;
    selectedRewatchesByTrack: Record<number, number>;
    rewatchProjection: DictionaryStatisticsRewatchProjection;
    onSelectedRewatchChanged: (track: number, rewatch: number) => void;
    onRewatchProjectionChanged: (track: number, projection: DictionaryStatisticsRewatchProjection) => void;
    onSentenceDialogState: (state: SentenceDialogState) => void;
}) {
    const { t } = useTranslation();
    const statusLabels = useMemo(
        () => ({
            [TokenStatus.UNCOLLECTED]: t('settings.dictionaryTokenStatus0'),
            [TokenStatus.UNKNOWN]: t('settings.dictionaryTokenStatus1'),
            [TokenStatus.LEARNING]: t('settings.dictionaryTokenStatus2'),
            [TokenStatus.GRADUATED]: t('settings.dictionaryTokenStatus3'),
            [TokenStatus.YOUNG]: t('settings.dictionaryTokenStatus4'),
            [TokenStatus.MATURE]: t('settings.dictionaryTokenStatus5'),
        }),
        [t]
    );
    const comprehensionInfoLines = useMemo(() => [t('statistics.info.comprehension')], [t]);
    const globalKnownInfoLines = useMemo(() => [t('statistics.info.globalKnownWords')], [t]);
    const wordDistributionInfoLines = useMemo(
        () => [t('statistics.info.wordDistribution'), t('statistics.info.occurrences'), t('statistics.info.frequency')],
        [t]
    );
    const sentenceStatisticsInfoLines = useMemo(() => [t('statistics.info.sentenceStatistics')], [t]);
    const projectedRewatchInfoLines = useMemo(
        () => [
            `${t('statistics.rewatchSelect')}: ${t('statistics.info.projectedRewatch')}`,
            `${t('settings.anki')}: ${t('statistics.anki.info.projectedCards')}`,
            `${t('settings.dictionaryWaniKaniSection')}: ${t('statistics.waniKani.info.projectedLevel')}`,
        ],
        [t]
    );
    const uniqueWordsPerSentenceLabel = t('statistics.uniqueWordsPerSentence');
    const knownWordsPerSentenceLabel = t('statistics.knownWordsPerSentence');
    const uncollectedLabel = statusLabels[TokenStatus.UNCOLLECTED];
    const unknownLabel = statusLabels[TokenStatus.UNKNOWN];
    const currentWatchTitle = t('statistics.currentWatch');
    const ankiStatisticsTitle = t('statistics.anki.ankiStatistics');
    const waniKaniStatisticsTitle = t('statistics.waniKani.waniKaniStatistics');
    const ankiStatisticsInfoLines = useMemo(() => [t('statistics.anki.info.ankiStatistics')], [t]);
    const waniKaniStatisticsInfoLines = useMemo(() => [t('statistics.waniKani.info.waniKaniStatistics')], [t]);
    const dueByTodayLabel = t('statistics.anki.dueByToday');
    const dueByTomorrowLabel = t('statistics.anki.dueByTomorrow');
    const dueByWeekLabel = t('statistics.anki.dueByWeek');
    const suspendedCardsLabel = t('statistics.anki.suspended');
    const ankiUnavailableMessage = t('statistics.anki.ankiNeedsToBeRunning');
    const emptyDeckBreakdownMessage = t('statistics.anki.noDeckBreakdown');
    const waniKaniUnavailableMessage = t('statistics.waniKani.waniKaniNeedsToBeAvailable');
    const emptyWaniKaniBreakdownMessage = t('statistics.waniKani.noWaniKaniBreakdown');
    const dictionaryWaniKaniApiToken =
        statisticsSnapshot.settings.dictionaryTracks[trackSnapshot.track]?.dictionaryWaniKaniApiToken ?? '';

    const totalSentences = trackSnapshot.progress.total;
    const selectedRewatchSnapshot = selectedRewatchSnapshotForTrack(trackSnapshot, selectedRewatchesByTrack);
    const projectedSentenceBuckets = selectedRewatchSnapshot?.sentenceBuckets ?? emptySentenceBuckets;
    const projectedKnownCount = selectedRewatchSnapshot?.numKnownTokens ?? 0;
    const projectedGlobalKnownCount = selectedRewatchSnapshot?.numDictionaryKnownTokens ?? 0;
    const projectedAverageWordsPerSentence = selectedRewatchSnapshot?.averageWordsPerSentence ?? 0;
    const projectedAverageKnownWordsPerSentence = selectedRewatchSnapshot?.averageKnownWordsPerSentence ?? 0;
    const projectedKnownPercent = selectedRewatchSnapshot?.knownPercent ?? 0;
    const projectedComprehension = selectedRewatchSnapshot?.comprehensionPercent ?? 0;
    const ankiTrackSnapshot = processDictionaryStatisticsAnkiTrackSnapshot(statisticsSnapshot, trackSnapshot.track);
    const waniKaniTrackSnapshot = processDictionaryStatisticsWaniKaniTrackSnapshot(
        statisticsSnapshot,
        trackSnapshot.track
    );
    const ankiAvailable = ankiTrackSnapshot.available === true;
    const waniKaniAvailable = waniKaniTrackSnapshot.available === true;
    const hasProjectedKnowledge =
        (ankiAvailable &&
            (hasProjectedAnkiUnknownCards(rewatchProjection) ||
                (rewatchProjection.ankiLearningOrAboveIsMature ?? false))) ||
        (waniKaniAvailable && rewatchProjection.waniKaniLevel !== undefined && rewatchProjection.waniKaniLevel > 0);
    const hideProjectedStats = selectedRewatchSnapshot?.rewatch === 0 && !hasProjectedKnowledge;
    const miningEnabled = trackSnapshot.progress.current >= trackSnapshot.progress.total;
    const ankiHasStats = ankiTrackSnapshot.deckSnapshots.length > 0;
    const waniKaniHasStats = waniKaniTrackSnapshot.uniqueWords > 0;
    const defaultReviewStatisticsSource: ReviewStatisticsSource =
        !ankiHasStats && waniKaniHasStats ? 'waniKani' : 'anki';
    const [selectedReviewStatisticsSource, setSelectedReviewStatisticsSource] = useState<ReviewStatisticsSource>();
    const [reviewStatisticsScrollRequest, setReviewStatisticsScrollRequest] = useState(0);
    const reviewStatisticsSectionRef = useRef<HTMLDivElement | null>(null);
    const shouldScrollToReviewStatisticsRef = useRef(false);
    useEffect(() => setSelectedReviewStatisticsSource(undefined), [statisticsSnapshot.mediaId]);
    useEffect(() => {
        setSelectedReviewStatisticsSource((source) => (source === 'savi' ? source : undefined));
    }, [trackSnapshot.track]);
    const raw = statisticsSnapshot.snapshots.find((row) => row.track === trackSnapshot.track);
    const reviewStatisticsSource = selectedReviewStatisticsSource ?? defaultReviewStatisticsSource;
    const handleReviewStatisticsSourceSelected = useCallback((source: ReviewStatisticsSource) => {
        shouldScrollToReviewStatisticsRef.current = true;
        setSelectedReviewStatisticsSource(source);
        setReviewStatisticsScrollRequest((request) => request + 1);
    }, []);
    useEffect(() => {
        if (!shouldScrollToReviewStatisticsRef.current) return;
        shouldScrollToReviewStatisticsRef.current = false;
        const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        reviewStatisticsSectionRef.current?.scrollIntoView({ behavior: reduce ? 'instant' : 'smooth', block: 'start' });
    }, [reviewStatisticsSource, reviewStatisticsScrollRequest]);
    const comprehensionBand = dictionaryStatisticsComprehensionBandForPercent(trackSnapshot.comprehensionPercent);

    return (
        <Box key={trackSnapshot.track} sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
            {(!trackSnapshot.progress.current || trackSnapshot.progress.current < totalSentences) && (
                <StatisticsProgress
                    label={`${trackSnapshot.progress.current} / ${totalSentences} · ${percentDisplay(trackSnapshot.progressPercent)}`}
                    value={trackSnapshot.progressPercent}
                    indeterminate={!(totalSentences > 0)}
                />
            )}

            <Box
                sx={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'flex-start',
                    gap: 2,
                    flexWrap: 'wrap',
                }}
            >
                <Box
                    sx={{
                        display: 'flex',
                        flexDirection: 'column',
                    }}
                >
                    <StatisticsSectionHeading
                        title={t('statistics.globalKnownWords')}
                        infoLines={globalKnownInfoLines}
                    />
                    <Typography variant="h6">{trackSnapshot.numDictionaryKnownTokens}</Typography>
                    <Typography color="text.secondary">
                        {`${t('settings.dictionaryTokenStateIgnored')}: ${trackSnapshot.numDictionaryIgnoredTokens}`}
                    </Typography>
                </Box>
            </Box>

            <Box>
                <StatisticsSectionHeading title={t('statistics.comprehension')} infoLines={comprehensionInfoLines} />
                <Typography variant="h6" sx={{ mb: 1, color: comprehensionBand.color, fontWeight: 600 }}>
                    {percentDisplay(trackSnapshot.comprehensionPercent)}
                </Typography>
                <ComprehensionScale value={trackSnapshot.comprehensionPercent} />
            </Box>

            <SentenceComprehensionGraph
                points={trackSnapshot.sentenceComprehensionPoints}
                onOpenSentenceDetails={(point) =>
                    onSentenceDialogState({
                        title: t('statistics.comprehension'),
                        subtitles: [currentWatchTitle, t('statistics.comprehension')],
                        entries: trackSnapshot.allSentenceEntries,
                        totalSentences,
                        miningEnabled,
                        highlightedSentenceIndex: point.sentence.index,
                    })
                }
            />

            <Box
                sx={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
                    gap: 2,
                }}
            >
                <TrackCount label={t('statistics.totalSentences')} count={totalSentences} />
                <TrackCount label={t('statistics.uniqueWords')} count={trackSnapshot.numUniqueTokens} />
                <TrackCount
                    label={t('statistics.knownWords')}
                    count={trackSnapshot.numKnownTokens}
                    detail={percentDisplay(trackSnapshot.knownPercent)}
                />
            </Box>

            <Box
                sx={{
                    display: 'grid',
                    gridTemplateColumns: { xs: '1fr', md: '1fr 1fr' },
                    gap: 2,
                }}
            >
                <Box sx={{ gridColumn: '1 / -1' }}>
                    <StatisticsSectionHeading
                        title={t('statistics.wordDistribution')}
                        infoLines={wordDistributionInfoLines}
                    />
                </Box>
                <Box>
                    <StatisticsSectionSubHeading>{t('statistics.statusDistribution')}</StatisticsSectionSubHeading>
                    {[
                        ...statusOrder.map((status) => ({
                            key: `${status}`,
                            label: statusLabels[status],
                            count: trackSnapshot.statusCounts.get(status)!.numUnique,
                            occurrences: trackSnapshot.statusCounts.get(status)!.numOccurrences,
                            color: trackSnapshot.statusColors[status],
                        })),
                        {
                            key: 'ignored',
                            label: t('settings.dictionaryTokenStateIgnored'),
                            count: trackSnapshot.numIgnoredTokens,
                            occurrences: trackSnapshot.numIgnoredOccurrences,
                            color: '#e0e0e0',
                        },
                    ].map((statusRow) => (
                        <DistributionRow
                            key={statusRow.key}
                            label={statusRow.label}
                            count={statusRow.count}
                            total={trackSnapshot.numUniqueTokens}
                            occurrences={statusRow.occurrences}
                        >
                            <StatusDistributionBar
                                value={percent(statusRow.count, trackSnapshot.numUniqueTokens)}
                                color={statusRow.color}
                            />
                        </DistributionRow>
                    ))}
                </Box>
                <Box>
                    <StatisticsSectionSubHeading>{t('statistics.frequency')}</StatisticsSectionSubHeading>
                    <FrequencyBucketRows
                        buckets={trackSnapshot.frequencyBuckets}
                        totalConsideredCount={trackSnapshot.consideredTokens}
                        statusColors={trackSnapshot.statusColors}
                        statusLabels={statusLabels}
                    />
                </Box>
            </Box>

            <Box
                sx={{
                    display: 'grid',
                    gap: 2,
                }}
            >
                <Box sx={{ gridColumn: '1 / -1' }}>
                    <StatisticsSectionHeading
                        title={t('statistics.sentenceStatistics')}
                        infoLines={sentenceStatisticsInfoLines}
                    />
                </Box>
                <Box>
                    <SentenceStatsPanel
                        title={currentWatchTitle}
                        totalSentences={totalSentences}
                        sentenceBuckets={trackSnapshot.sentenceBuckets}
                        uncollectedLabel={uncollectedLabel}
                        unknownLabel={unknownLabel}
                        uniqueWordsPerSentenceLabel={uniqueWordsPerSentenceLabel}
                        uniqueWordsPerSentence={trackSnapshot.averageWordsPerSentence}
                        knownWordsPerSentenceLabel={knownWordsPerSentenceLabel}
                        knownWordsPerSentence={trackSnapshot.averageKnownWordsPerSentence}
                        knownSentencesLabel={t('statistics.knownSentences')}
                        knownWordsCount={trackSnapshot.numKnownTokens}
                        knownWordsLabel={t('statistics.knownWords')}
                        knownWordsPercent={trackSnapshot.knownPercent}
                        comprehensionLabel={t('statistics.comprehension')}
                        comprehensionPercent={trackSnapshot.comprehensionPercent}
                        globalKnownLabel={t('statistics.globalKnownWords')}
                        globalKnownCount={trackSnapshot.numDictionaryKnownTokens}
                        extraStats={<KnowledgeStats snapshot={trackSnapshot} />}
                        sentenceFiltersPosition="top"
                        onOpenSentenceBucketDetails={(bucket) => {
                            const bucketData = sentenceDialogBucketData(bucket, trackSnapshot.sentenceBuckets, {
                                knownSentencesLabel: t('statistics.knownSentences'),
                                uncollectedLabel,
                                unknownLabel,
                            });
                            if (!bucketData) return;
                            onSentenceDialogState({
                                title: bucketData.label,
                                subtitles: [currentWatchTitle, bucketData.label],
                                entries: bucketData.entries,
                                totalSentences,
                                miningEnabled,
                            });
                        }}
                    />
                </Box>
                <Box>
                    <SentenceStatsPanel
                        title={t('statistics.projected')}
                        infoLines={projectedRewatchInfoLines}
                        totalSentences={totalSentences}
                        sentenceBuckets={projectedSentenceBuckets}
                        uncollectedLabel={uncollectedLabel}
                        unknownLabel={unknownLabel}
                        uniqueWordsPerSentenceLabel={uniqueWordsPerSentenceLabel}
                        uniqueWordsPerSentence={projectedAverageWordsPerSentence}
                        knownWordsPerSentenceLabel={knownWordsPerSentenceLabel}
                        knownWordsPerSentence={projectedAverageKnownWordsPerSentence}
                        knownSentencesLabel={t('statistics.knownSentences')}
                        knownWordsCount={projectedKnownCount}
                        knownWordsLabel={t('statistics.knownWords')}
                        knownWordsPercent={projectedKnownPercent}
                        comprehensionLabel={t('statistics.comprehension')}
                        comprehensionPercent={projectedComprehension}
                        globalKnownLabel={t('statistics.globalKnownWords')}
                        globalKnownCount={projectedGlobalKnownCount}
                        headerEndAction={
                            selectedRewatchSnapshot !== undefined ? (
                                <ProjectedRewatchSelect
                                    rewatchSnapshots={trackSnapshot.rewatchSnapshots}
                                    selectedRewatch={selectedRewatchSnapshot.rewatch}
                                    onSelectedRewatchChanged={(rewatch) =>
                                        onSelectedRewatchChanged(trackSnapshot.track, rewatch)
                                    }
                                />
                            ) : undefined
                        }
                        headerAction={
                            selectedRewatchSnapshot !== undefined && (ankiAvailable || waniKaniAvailable) ? (
                                <ProjectedProjectionControls
                                    unknownAnkiCardsByDeck={trackSnapshot.unknownAnkiCardsByDeck}
                                    ankiAvailable={ankiAvailable}
                                    waniKaniAvailable={waniKaniAvailable}
                                    projection={rewatchProjection}
                                    waniKaniApiToken={dictionaryWaniKaniApiToken}
                                    onProjectionChanged={(projection) =>
                                        onRewatchProjectionChanged(trackSnapshot.track, projection)
                                    }
                                />
                            ) : undefined
                        }
                        extraStats={
                            selectedRewatchSnapshot !== undefined ? (
                                <KnowledgeStats snapshot={selectedRewatchSnapshot} />
                            ) : undefined
                        }
                        hideStats={hideProjectedStats}
                        sentenceFiltersPosition="bottom"
                        onOpenSentenceBucketDetails={(bucket) => {
                            if (selectedRewatchSnapshot === undefined) return;
                            const bucketData = sentenceDialogBucketData(
                                bucket,
                                selectedRewatchSnapshot.sentenceBuckets,
                                {
                                    knownSentencesLabel: t('statistics.knownSentences'),
                                    uncollectedLabel,
                                    unknownLabel,
                                }
                            );
                            if (!bucketData) return;
                            onSentenceDialogState({
                                title: bucketData.label,
                                subtitles: [
                                    t('statistics.projectedRewatch'),
                                    t('statistics.rewatchOption', {
                                        rewatch: selectedRewatchSnapshot.rewatch,
                                    }),
                                    bucketData.label,
                                ],
                                entries: bucketData.entries,
                                totalSentences,
                                miningEnabled,
                            });
                        }}
                    />
                </Box>
            </Box>

            <Box ref={reviewStatisticsSectionRef} sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                <ReviewStatisticsSourceSelector
                    selectedSource={reviewStatisticsSource}
                    onSelectedSource={handleReviewStatisticsSourceSelected}
                    ankiLabel={ankiStatisticsTitle}
                    waniKaniLabel={waniKaniStatisticsTitle}
                />
                <Box>
                    {reviewStatisticsSource === 'savi' ? (
                        raw && (
                            <TrackReview
                                key={JSON.stringify([cloudUrl, statisticsSnapshot.mediaId, raw.track])}
                                snapshot={raw}
                                cloudUrl={cloudUrl}
                            />
                        )
                    ) : reviewStatisticsSource === 'anki' ? (
                        <AnkiStatisticsSection
                            snapshot={ankiTrackSnapshot}
                            statusLabels={statusLabels}
                            statusColors={trackSnapshot.statusColors}
                            title={ankiStatisticsTitle}
                            infoLines={ankiStatisticsInfoLines}
                            dueByTodayLabel={dueByTodayLabel}
                            dueByTomorrowLabel={dueByTomorrowLabel}
                            dueByWeekLabel={dueByWeekLabel}
                            suspendedCardsLabel={suspendedCardsLabel}
                            frequencyLabel={t('statistics.frequency')}
                            unavailableMessage={ankiUnavailableMessage}
                            emptyDeckBreakdownMessage={emptyDeckBreakdownMessage}
                        />
                    ) : (
                        <WaniKaniStatisticsSection
                            snapshot={waniKaniTrackSnapshot}
                            statusLabels={statusLabels}
                            statusColors={trackSnapshot.statusColors}
                            title={waniKaniStatisticsTitle}
                            infoLines={waniKaniStatisticsInfoLines}
                            dueByTodayLabel={dueByTodayLabel}
                            dueByTomorrowLabel={dueByTomorrowLabel}
                            dueByWeekLabel={dueByWeekLabel}
                            frequencyLabel={t('statistics.frequency')}
                            unavailableMessage={waniKaniUnavailableMessage}
                            emptyMessage={emptyWaniKaniBreakdownMessage}
                        />
                    )}
                </Box>
            </Box>
        </Box>
    );
}
