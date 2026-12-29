import {
    DictionaryStatisticsAnkiTrackSnapshot,
    DictionaryStatisticsFrequencyBucket,
    DictionaryStatisticsWaniKaniTrackSnapshot,
    DictionaryStatisticsTrackSnapshot,
    percentDisplay,
} from '@/lib/dictionary-statistics';
import { TokenStatus } from '@/lib/settings';
import { useTranslation } from 'react-i18next';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import { FrequencyBucketRows } from './charts';
import {
    StatBoxes,
    StatRow,
    StatisticsProgress,
    StatisticsSectionHeading,
    StatisticsSectionSubHeading,
    StatisticsSelector,
} from './presentation';

function ReviewFrequencyBuckets({
    label,
    buckets,
    totalConsideredCount,
    statusColors,
    statusLabels,
}: {
    label: string;
    buckets: DictionaryStatisticsFrequencyBucket[];
    totalConsideredCount: number;
    statusColors: DictionaryStatisticsTrackSnapshot['statusColors'];
    statusLabels: Record<TokenStatus, string>;
}) {
    return (
        <Box>
            <Typography variant="subtitle2" sx={{ mb: 1 }}>
                {label}
            </Typography>
            <FrequencyBucketRows
                buckets={buckets}
                hideEmpty
                totalConsideredCount={totalConsideredCount}
                statusColors={statusColors}
                statusLabels={statusLabels}
            />
        </Box>
    );
}

export function AnkiStatisticsSection({
    snapshot,
    statusLabels,
    statusColors,
    title,
    infoLines,
    dueByTodayLabel,
    dueByTomorrowLabel,
    dueByWeekLabel,
    suspendedCardsLabel,
    frequencyLabel,
    unavailableMessage,
    emptyDeckBreakdownMessage,
}: {
    snapshot: DictionaryStatisticsAnkiTrackSnapshot;
    statusLabels: Record<TokenStatus, string>;
    statusColors: DictionaryStatisticsTrackSnapshot['statusColors'];
    title: string;
    infoLines?: string[];
    dueByTodayLabel: string;
    dueByTomorrowLabel: string;
    dueByWeekLabel: string;
    suspendedCardsLabel: string;
    frequencyLabel: string;
    unavailableMessage: string;
    emptyDeckBreakdownMessage: string;
}) {
    const { t } = useTranslation();
    return (
        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
            <StatisticsSectionHeading title={title} infoLines={infoLines} />

            {snapshot.progress !== undefined &&
                snapshot.progress.total > 0 &&
                snapshot.progress.current < snapshot.progress.total && (
                    <StatisticsProgress
                        label={percentDisplay(snapshot.progressPercent)}
                        value={snapshot.progressPercent}
                    />
                )}

            {snapshot.available === false ? (
                <Typography color="text.secondary">{unavailableMessage}</Typography>
            ) : (
                <>
                    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}>
                        {snapshot.deckSnapshots.length === 0 ? (
                            <Typography color="text.secondary">{emptyDeckBreakdownMessage}</Typography>
                        ) : (
                            snapshot.deckSnapshots.map((deckSnapshot) => (
                                <Box
                                    key={deckSnapshot.deckName}
                                    sx={{
                                        p: 1.5,
                                        borderRadius: 1,
                                        border: '1px solid',
                                        borderColor: 'divider',
                                        display: 'flex',
                                        flexDirection: 'column',
                                        gap: 1.5,
                                    }}
                                >
                                    <StatisticsSectionSubHeading>{deckSnapshot.deckName}</StatisticsSectionSubHeading>

                                    <StatBoxes
                                        keyPrefix={deckSnapshot.deckName}
                                        stats={[
                                            { label: dueByTodayLabel, value: deckSnapshot.dueCounts.today },
                                            { label: dueByTomorrowLabel, value: deckSnapshot.dueCounts.tomorrow },
                                            { label: dueByWeekLabel, value: deckSnapshot.dueCounts.week },
                                            { label: suspendedCardsLabel, value: deckSnapshot.suspendedCards },
                                        ]}
                                    />

                                    {deckSnapshot.modelSnapshots.length > 0 && (
                                        <Box>
                                            <Box sx={{ display: 'flex', flexDirection: 'column', gap: 0.75 }}>
                                                {deckSnapshot.modelSnapshots.map((modelSnapshot) => (
                                                    <Box
                                                        key={`${deckSnapshot.deckName}-${modelSnapshot.modelName}`}
                                                        sx={{
                                                            p: 1.5,
                                                            borderRadius: 1,
                                                            border: '1px solid',
                                                            borderColor: 'divider',
                                                            display: 'flex',
                                                            flexDirection: 'column',
                                                            gap: 1,
                                                        }}
                                                    >
                                                        <StatisticsSectionSubHeading>
                                                            {modelSnapshot.modelName}
                                                        </StatisticsSectionSubHeading>
                                                        <StatRow
                                                            label={t('statistics.uniqueWords')}
                                                            value={modelSnapshot.uniqueWords}
                                                        />
                                                        <ReviewFrequencyBuckets
                                                            label={frequencyLabel}
                                                            buckets={modelSnapshot.frequencyBuckets}
                                                            totalConsideredCount={modelSnapshot.uniqueWords}
                                                            statusColors={statusColors}
                                                            statusLabels={statusLabels}
                                                        />
                                                    </Box>
                                                ))}
                                            </Box>
                                        </Box>
                                    )}
                                </Box>
                            ))
                        )}
                    </Box>
                </>
            )}
        </Box>
    );
}

export function WaniKaniStatisticsSection({
    snapshot,
    statusLabels,
    statusColors,
    title,
    infoLines,
    dueByTodayLabel,
    dueByTomorrowLabel,
    dueByWeekLabel,
    frequencyLabel,
    unavailableMessage,
    emptyMessage,
}: {
    snapshot: DictionaryStatisticsWaniKaniTrackSnapshot;
    statusLabels: Record<TokenStatus, string>;
    statusColors: DictionaryStatisticsTrackSnapshot['statusColors'];
    title: string;
    infoLines?: string[];
    dueByTodayLabel: string;
    dueByTomorrowLabel: string;
    dueByWeekLabel: string;
    frequencyLabel: string;
    unavailableMessage: string;
    emptyMessage: string;
}) {
    const { t } = useTranslation();
    return (
        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
            <StatisticsSectionHeading title={title} infoLines={infoLines} />

            {snapshot.available === false ? (
                <Typography color="text.secondary">{unavailableMessage}</Typography>
            ) : snapshot.uniqueWords === 0 ? (
                <Typography color="text.secondary">{emptyMessage}</Typography>
            ) : (
                <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}>
                    <StatBoxes
                        keyPrefix="wanikani"
                        stats={[
                            { label: dueByTodayLabel, value: snapshot.dueCounts.today },
                            { label: dueByTomorrowLabel, value: snapshot.dueCounts.tomorrow },
                            { label: dueByWeekLabel, value: snapshot.dueCounts.week },
                            { label: t('statistics.uniqueWords'), value: snapshot.uniqueWords },
                        ]}
                    />

                    <ReviewFrequencyBuckets
                        label={frequencyLabel}
                        buckets={snapshot.frequencyBuckets}
                        totalConsideredCount={snapshot.uniqueWords}
                        statusColors={statusColors}
                        statusLabels={statusLabels}
                    />
                </Box>
            )}
        </Box>
    );
}

export type ReviewStatisticsSource = 'anki' | 'waniKani';

export function ReviewStatisticsSourceSelector({
    selectedSource,
    onSelectedSource,
    ankiLabel,
    waniKaniLabel,
}: {
    selectedSource: ReviewStatisticsSource;
    onSelectedSource: (source: ReviewStatisticsSource) => void;
    ankiLabel: string;
    waniKaniLabel: string;
}) {
    return (
        <StatisticsSelector<ReviewStatisticsSource>
            selected={selectedSource}
            onSelect={onSelectedSource}
            options={[
                { value: 'anki', label: ankiLabel },
                { value: 'waniKani', label: waniKaniLabel },
            ]}
        />
    );
}
