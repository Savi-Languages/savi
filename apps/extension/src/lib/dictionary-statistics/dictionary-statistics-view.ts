import { Progress } from '@/lib';
import { TokenState } from '@/lib/settings';
import { DictionaryStatisticsRawTrackSnapshot, DictionaryStatisticsSnapshot } from '@/lib/dictionary-statistics';
import { TokenStatusInfo } from '@/lib/dictionary-db';
import { getTokenStatus } from '@/lib/util';
import type {
    DictionaryStatisticsRewatchProjection,
    DictionaryStatisticsTrackSnapshot,
    DictionaryStatisticsRewatchProjectionsByTrack,
    DictionaryStatisticsAnkiTrackSnapshot,
    DictionaryStatisticsAnkiDueCounts,
    ProcessedTokenSnapshot,
    DictionaryStatisticsWaniKaniTrackSnapshot,
    DictionaryStatisticsSentenceBuckets,
} from './snapshots/model';
import {
    processSentenceSnapshots,
    mergeSentenceTokenSnapshots,
    evaluateSentenceSnapshot,
    sentenceTotals,
    buildSentenceBucketData,
    allSentenceEntries,
} from './snapshots/sentences';
import {
    dictionaryCountsFromRaw,
    statusCountsAndFrequencies,
    statusCountsAndFrequenciesForSnapshots,
} from './snapshots/frequency';
import {
    sortedUnknownAnkiCardIds,
    groupUnknownAnkiCardIdsByDeck,
    projectedUnknownAnkiCardIds,
    projectionData,
    rewatchSnapshotsFromRaw,
} from './snapshots/projection';
import {
    sentenceAveragesFromTotals,
    sentenceComprehensionPointsFromSentenceTotals,
    comprehensionFromStatusOccurrences,
    percent,
    emptyAnkiDueCounts,
    dictionaryTokenForGroupingKey,
    hasCardId,
    incrementAnkiDueCounts,
    waniKaniDueAssignmentSets,
    hasWaniKani,
    incrementWaniKaniDueCounts,
    hasAssignmentId,
} from './snapshots/counts';
export {
    type DictionaryComprehensionBand,
    dictionaryStatisticsComprehensionBands,
    type DictionaryStatisticsSentenceSort,
    type DictionaryStatisticsSentenceSortDirection,
    type DictionaryStatisticsSentenceSortState,
    type DictionaryStatisticsSentenceDialogBucket,
    type DictionaryStatisticsTokenStatusCount,
    type DictionaryStatisticsTokenStatusCounts,
    type DictionaryStatisticsFrequencyBucketStatusCount,
    type DictionaryStatisticsFrequencyBucketStatusCounts,
    type DictionaryStatisticsSentenceStatusCounts,
    type DictionaryStatisticsSentenceTotals,
    type DictionaryStatisticsFrequencyBucket,
    type DictionaryStatisticsSentenceComprehensionPoint,
    type DictionaryStatisticsSentenceBucketEntry,
    type DictionaryStatisticsSentenceUncollectedBucket,
    type DictionaryStatisticsSentenceUnknownBucket,
    type DictionaryStatisticsSentenceBuckets,
    type DictionaryStatisticsRewatchProjection,
    type DictionaryStatisticsRewatchProjectionsByTrack,
    type DictionaryStatisticsAnkiUnknownCardsByDeck,
    type DictionaryStatisticsAnkiDeckProjectionStats,
    type DictionaryStatisticsWaniKaniProjectionStats,
    type DictionaryStatisticsRewatchSnapshot,
    type DictionaryStatisticsTrackSnapshot,
    type DictionaryStatisticsAnkiDueCounts,
    type DictionaryStatisticsWaniKaniDueCounts,
    type DictionaryStatisticsAnkiDeckModelSnapshot,
    type DictionaryStatisticsAnkiDeckSnapshot,
    type DictionaryStatisticsAnkiTrackSnapshot,
    type DictionaryStatisticsWaniKaniTrackSnapshot,
} from './snapshots/model';
export {
    clampPercent,
    percent,
    percentDisplay,
    dictionaryStatisticsComprehensionBandForPercent,
    averageDisplay,
    countPercentOccurrencesDisplay,
    sentenceComprehensionPointLabel,
    sentenceComprehensionXAxisLabels,
} from './snapshots/counts';
export {
    defaultDictionaryStatisticsSentenceSortDirection,
    defaultDictionaryStatisticsSentenceSortState,
    nextDictionaryStatisticsSentenceSortCategory,
    nextDictionaryStatisticsSentenceSortDirection,
    statusSentenceBucketLabel,
    sentenceDialogBucketData,
    selectedRewatchSnapshotForTrack,
    sortDictionaryStatisticsSentenceBucketEntries,
} from './snapshots/sorting';

function processDictionaryStatisticsTrackSnapshot(
    snapshot: DictionaryStatisticsSnapshot,
    trackSnapshot: DictionaryStatisticsRawTrackSnapshot,
    projection: DictionaryStatisticsRewatchProjection = {}
): DictionaryStatisticsTrackSnapshot {
    const { dictionary, sentences } = trackSnapshot.stats;
    const aggregateSentenceSnapshots = processSentenceSnapshots(sentences, 'lemma');
    const sentenceFilterSnapshots = processSentenceSnapshots(sentences, 'surface');
    const dictionaryAnkiTreatSuspended =
        snapshot.settings.dictionaryTracks[trackSnapshot.track]?.dictionaryAnkiTreatSuspended ?? 'NORMAL';
    const dictionaryCounts = dictionaryCountsFromRaw(dictionary, dictionaryAnkiTreatSuspended);

    const aggregateTokens = mergeSentenceTokenSnapshots(aggregateSentenceSnapshots);
    const sentenceFilterTokens = mergeSentenceTokenSnapshots(sentenceFilterSnapshots);
    const aggregateTokenEntries = Array.from(aggregateTokens.entries());
    const sentenceFilterTokenEntries = Array.from(sentenceFilterTokens.entries());
    const cardsInfo = snapshot.anki.cardsInfo ?? {};
    const unknownAnkiCardIds = sortedUnknownAnkiCardIds(snapshot.anki.cardsStatus, cardsInfo);
    const unknownAnkiCardsByDeck = groupUnknownAnkiCardIdsByDeck(unknownAnkiCardIds, cardsInfo);
    const projectedAnkiCardIds = projectedUnknownAnkiCardIds(unknownAnkiCardsByDeck, projection);
    const waniKaniLevel =
        projection.waniKaniLevel !== undefined &&
        Number.isFinite(projection.waniKaniLevel) &&
        projection.waniKaniLevel > 0
            ? Math.floor(projection.waniKaniLevel)
            : undefined;
    const projectionOptions = {
        dictionaryTokens: dictionary.tokens,
        cardsInfo,
        dictionaryAnkiTreatSuspended,
    };
    const currentKnowledgeData = projectionData(aggregateTokenEntries, {
        ...projectionOptions,
        ankiCardIds: new Set<number>(),
        ankiLearningOrAboveIsMature: false,
    });
    const aggregateProjectedData = projectionData(aggregateTokenEntries, {
        ...projectionOptions,
        ankiCardIds: projectedAnkiCardIds,
        ankiLearningOrAboveIsMature: projection.ankiLearningOrAboveIsMature ?? false,
        waniKaniLevel,
    });
    const sentenceFilterProjectedData = projectionData(sentenceFilterTokenEntries, {
        ...projectionOptions,
        ankiCardIds: projectedAnkiCardIds,
        ankiLearningOrAboveIsMature: projection.ankiLearningOrAboveIsMature ?? false,
        waniKaniLevel,
    });
    const sentenceTokenCounts = statusCountsAndFrequencies(aggregateTokens);

    const {
        statusCounts,
        frequencyBuckets,
        consideredTokens,
        numIgnoredTokens,
        numIgnoredOccurrences,
        numKnownTokens,
    } = sentenceTokenCounts;
    const evaluatedSentenceSnapshots = aggregateSentenceSnapshots.map((sentenceSnapshot) =>
        evaluateSentenceSnapshot(sentenceSnapshot)
    );
    const evaluatedSentenceFilters = sentenceFilterSnapshots.map((sentenceSnapshot) =>
        evaluateSentenceSnapshot(sentenceSnapshot)
    );
    const currentSentenceTotals = sentenceTotals(evaluatedSentenceSnapshots);
    const { averageWordsPerSentence, averageKnownWordsPerSentence } = sentenceAveragesFromTotals(currentSentenceTotals);
    const currentSentenceBuckets = buildSentenceBucketData(evaluatedSentenceFilters, sentenceFilterTokens);
    const sentenceComprehensionPoints = sentenceComprehensionPointsFromSentenceTotals(currentSentenceTotals);
    const trackAllSentenceEntries = allSentenceEntries(evaluatedSentenceSnapshots, aggregateTokens);
    const comprehensionPercent = comprehensionFromStatusOccurrences(statusCounts);
    const rewatchSnapshots = rewatchSnapshotsFromRaw(
        dictionaryCounts.numKnownTokens,
        aggregateTokens,
        aggregateSentenceSnapshots,
        sentenceFilterTokens,
        sentenceFilterSnapshots,
        sentenceTokenCounts.numKnownTokens,
        sentenceTokenCounts.consideredTokens,
        aggregateProjectedData,
        sentenceFilterProjectedData
    );

    return {
        track: trackSnapshot.track,
        progress: trackSnapshot.progress,
        progressPercent: percent(trackSnapshot.progress.current, trackSnapshot.progress.total),
        statusColors: trackSnapshot.statusColors,
        numDictionaryKnownTokens: dictionaryCounts.numKnownTokens,
        numDictionaryIgnoredTokens: dictionaryCounts.numIgnoredTokens,
        numUniqueTokens: aggregateTokens.size,
        consideredTokens,
        numIgnoredTokens,
        numIgnoredOccurrences,
        numKnownTokens,
        knownPercent: percent(numKnownTokens, consideredTokens),
        comprehensionPercent,
        averageWordsPerSentence,
        averageKnownWordsPerSentence,
        sentenceTotals: currentSentenceTotals,
        sentenceComprehensionPoints,
        allSentenceEntries: trackAllSentenceEntries,
        statusCounts,
        frequencyBuckets,
        sentenceBuckets: currentSentenceBuckets,
        ankiDeckStats: currentKnowledgeData.ankiDeckStats,
        waniKaniStats: currentKnowledgeData.waniKaniStats,
        rewatchSnapshots,
        totalUnknownAnkiCards: unknownAnkiCardIds.length,
        unknownAnkiCardsByDeck: unknownAnkiCardsByDeck.map(({ deckName, totalUnknownCards }) => ({
            deckName,
            totalUnknownCards,
        })),
    };
}

export function processDictionaryStatisticsSnapshot(
    snapshot?: DictionaryStatisticsSnapshot,
    projectionsByTrack: DictionaryStatisticsRewatchProjectionsByTrack = {}
): DictionaryStatisticsTrackSnapshot[] {
    return (
        snapshot?.snapshots.map((trackSnapshot) =>
            processDictionaryStatisticsTrackSnapshot(snapshot, trackSnapshot, projectionsByTrack[trackSnapshot.track])
        ) ?? []
    );
}

export function processDictionaryStatisticsAnkiTrackSnapshot(
    snapshot: DictionaryStatisticsSnapshot | undefined,
    track: number
): DictionaryStatisticsAnkiTrackSnapshot {
    const dueCounts = emptyAnkiDueCounts();
    const progressPercent = snapshot?.anki.progress
        ? percent(snapshot.anki.progress.current, snapshot.anki.progress.total)
        : 0;
    const rawTrackSnapshot = snapshot?.snapshots.find((candidate) => candidate.track === track);
    if (!snapshot || !rawTrackSnapshot) {
        return {
            available: snapshot?.anki.available,
            progress: snapshot?.anki.progress,
            progressPercent,
            dueCounts,
            deckSnapshots: [],
        };
    }

    const dueByToday = new Set(snapshot.anki.dueCards?.[0] ?? []);
    const dueByTomorrow = new Set(snapshot.anki.dueCards?.[1] ?? []);
    const dueByWeek = new Set(snapshot.anki.dueCards?.[7] ?? []);
    const cardsInfo = snapshot.anki.cardsInfo ?? {};
    const dictionaryAnkiTreatSuspended =
        snapshot.settings.dictionaryTracks[track]?.dictionaryAnkiTreatSuspended ?? 'NORMAL';
    const sentenceSnapshots = processSentenceSnapshots(rawTrackSnapshot.stats.sentences, 'lemma');
    const tokens = mergeSentenceTokenSnapshots(sentenceSnapshots);
    const deckDueCounts = new Map<string, DictionaryStatisticsAnkiDueCounts>();
    const deckSuspendedCardIds = new Map<string, Set<number>>();
    const deckModelTokenSnapshots = new Map<string, Map<string, ProcessedTokenSnapshot[]>>();

    for (const [tokenKey, tokenSnapshot] of tokens.entries()) {
        if (tokenSnapshot.ignored) continue;

        const token = dictionaryTokenForGroupingKey(tokenKey, rawTrackSnapshot.stats.dictionary.tokens);
        if (token?.states.includes(TokenState.IGNORED)) continue;

        const tokenStatuses = (tokenSnapshot.externalCandidateStatuses ?? token?.statuses ?? []).filter(hasCardId);
        if (!tokenStatuses.length) continue;

        incrementAnkiDueCounts(dueCounts, tokenStatuses, dueByToday, dueByTomorrow, dueByWeek);

        const deckStatuses = new Map<string, (TokenStatusInfo & { cardId: number })[]>();
        for (const status of tokenStatuses) {
            const cardInfo = cardsInfo[status.cardId];
            const deckName = cardInfo?.deckName;
            if (!deckName) continue;
            const statusesForDeck = deckStatuses.get(deckName) ?? [];
            statusesForDeck.push(status);
            deckStatuses.set(deckName, statusesForDeck);

            if (status.suspended) {
                const suspendedCardIds = deckSuspendedCardIds.get(deckName) ?? new Set<number>();
                suspendedCardIds.add(status.cardId);
                deckSuspendedCardIds.set(deckName, suspendedCardIds);
            }
        }

        for (const [deckName, statuses] of deckStatuses.entries()) {
            const dueCountsForDeck = deckDueCounts.get(deckName) ?? emptyAnkiDueCounts();
            incrementAnkiDueCounts(dueCountsForDeck, statuses, dueByToday, dueByTomorrow, dueByWeek);
            deckDueCounts.set(deckName, dueCountsForDeck);

            const modelStatuses = new Map<string, (TokenStatusInfo & { cardId: number })[]>();
            for (const status of statuses) {
                const modelName = cardsInfo[status.cardId]?.modelName;
                if (!modelName) continue;
                const statusesForModel = modelStatuses.get(modelName) ?? [];
                statusesForModel.push(status);
                modelStatuses.set(modelName, statusesForModel);
            }

            if (!modelStatuses.size) continue;

            const modelSnapshotsForDeck =
                deckModelTokenSnapshots.get(deckName) ?? new Map<string, ProcessedTokenSnapshot[]>();
            for (const [modelName, statusesForModel] of modelStatuses.entries()) {
                const tokenStatus = getTokenStatus(statusesForModel, dictionaryAnkiTreatSuspended);
                const modelTokens = modelSnapshotsForDeck.get(modelName) ?? [];
                modelTokens.push({
                    status: tokenStatus,
                    ignored: false,
                    frequency: tokenSnapshot.frequency,
                    numOccurrences: tokenSnapshot.numOccurrences,
                });
                modelSnapshotsForDeck.set(modelName, modelTokens);
            }
            deckModelTokenSnapshots.set(deckName, modelSnapshotsForDeck);
        }
    }

    return {
        available: snapshot.anki.available,
        progress: snapshot.anki.progress,
        progressPercent,
        dueCounts,
        deckSnapshots: Array.from(deckModelTokenSnapshots.entries())
            .map(([deckName, modelTokenSnapshots]) => {
                return {
                    deckName,
                    dueCounts: deckDueCounts.get(deckName) ?? emptyAnkiDueCounts(),
                    suspendedCards: deckSuspendedCardIds.get(deckName)?.size ?? 0,
                    modelSnapshots: Array.from(modelTokenSnapshots.entries())
                        .map(([modelName, modelTokens]) => {
                            const { consideredTokens, frequencyBuckets } =
                                statusCountsAndFrequenciesForSnapshots(modelTokens);
                            return {
                                modelName,
                                uniqueWords: consideredTokens,
                                frequencyBuckets,
                            };
                        })
                        .filter((modelSnapshot) => modelSnapshot.uniqueWords > 0)
                        .sort((left, right) => left.modelName.localeCompare(right.modelName)),
                };
            })
            .filter((deckSnapshot) => deckSnapshot.modelSnapshots.length > 0)
            .sort((left, right) => left.deckName.localeCompare(right.deckName)),
    };
}

export function processDictionaryStatisticsWaniKaniTrackSnapshot(
    snapshot: DictionaryStatisticsSnapshot | undefined,
    track: number
): DictionaryStatisticsWaniKaniTrackSnapshot {
    const dueCounts = emptyAnkiDueCounts();
    const waniKaniSnapshot = snapshot?.waniKani?.[track];
    const rawTrackSnapshot = snapshot?.snapshots.find((candidate) => candidate.track === track);
    if (!snapshot || !rawTrackSnapshot) {
        return {
            available: waniKaniSnapshot?.available,
            dueCounts,
            uniqueWords: 0,
            frequencyBuckets: [],
        };
    }

    const { dueByToday, dueByTomorrow, dueByWeek } = waniKaniDueAssignmentSets(waniKaniSnapshot);
    const sentenceSnapshots = processSentenceSnapshots(rawTrackSnapshot.stats.sentences, 'lemma');
    const tokens = mergeSentenceTokenSnapshots(sentenceSnapshots);
    const waniKaniTokenSnapshots: ProcessedTokenSnapshot[] = [];

    for (const [tokenKey, tokenSnapshot] of tokens.entries()) {
        if (tokenSnapshot.ignored) continue;

        const token = dictionaryTokenForGroupingKey(tokenKey, rawTrackSnapshot.stats.dictionary.tokens);
        if (token?.states.includes(TokenState.IGNORED)) continue;

        const tokenStatuses = (tokenSnapshot.externalCandidateStatuses ?? token?.statuses ?? []).filter(hasWaniKani);
        if (!tokenStatuses.length) continue;

        incrementWaniKaniDueCounts(
            dueCounts,
            tokenStatuses.filter(hasAssignmentId),
            dueByToday,
            dueByTomorrow,
            dueByWeek
        );
        waniKaniTokenSnapshots.push({
            status: getTokenStatus(tokenStatuses, 'NORMAL'),
            ignored: false,
            frequency: tokenSnapshot.frequency,
            numOccurrences: tokenSnapshot.numOccurrences,
        });
    }

    const { consideredTokens, frequencyBuckets } = statusCountsAndFrequenciesForSnapshots(waniKaniTokenSnapshots);
    return {
        available: waniKaniSnapshot?.available,
        dueCounts,
        uniqueWords: consideredTokens,
        frequencyBuckets,
    };
}

export interface DictionarySimplifiedStatisticsTrackSnapshot {
    comprehensionPercent: number;
    sentenceBuckets: DictionaryStatisticsSentenceBuckets;
    progress: Progress;
}

export function processSimplifiedDictionaryStatistics(
    snapshot?: DictionaryStatisticsSnapshot
): DictionarySimplifiedStatisticsTrackSnapshot[] {
    return (
        snapshot?.snapshots?.map((trackSnapshot) =>
            processSimplifiedDictionaryStatisticsTrackSnapshot(trackSnapshot)
        ) ?? []
    );
}

function processSimplifiedDictionaryStatisticsTrackSnapshot(
    trackSnapshot: DictionaryStatisticsRawTrackSnapshot
): DictionarySimplifiedStatisticsTrackSnapshot {
    const { sentences } = trackSnapshot.stats;
    const aggregateSentenceSnapshots = processSentenceSnapshots(sentences, 'lemma');
    const sentenceFilterSnapshots = processSentenceSnapshots(sentences, 'surface');
    const aggregateTokens = mergeSentenceTokenSnapshots(aggregateSentenceSnapshots);
    const sentenceFilterTokens = mergeSentenceTokenSnapshots(sentenceFilterSnapshots);
    const { statusCounts } = statusCountsAndFrequencies(aggregateTokens);
    const evaluatedSentenceSnapshots = sentenceFilterSnapshots.map((sentenceSnapshot) =>
        evaluateSentenceSnapshot(sentenceSnapshot)
    );
    const sentenceBuckets = buildSentenceBucketData(evaluatedSentenceSnapshots, sentenceFilterTokens);
    const comprehensionPercent = comprehensionFromStatusOccurrences(statusCounts);
    const progress = trackSnapshot.progress;
    return { comprehensionPercent, sentenceBuckets, progress };
}
