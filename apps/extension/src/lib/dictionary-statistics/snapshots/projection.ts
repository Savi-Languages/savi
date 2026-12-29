import { isTokenStatusKnown, TokenStatus } from '@/lib/settings';
import { DictionaryStatisticsSnapshot } from '@/lib/dictionary-statistics';
import { TokenStatusInfo } from '@/lib/dictionary-db';
import { getTokenStatus } from '@/lib/util';
import {
    type ProcessedTokenSnapshot,
    type DictionaryStatisticsDictionaryTokens,
    type DictionaryStatisticsAnkiUnknownCardsByDeck,
    type DictionaryStatisticsRewatchProjection,
    type DictionaryStatisticsAnkiDeckProjectionStats,
    type DictionaryStatisticsWaniKaniProjectionStats,
    fullyKnownTokenStatus,
    type ProcessedTokenSnapshots,
    type ProcessedSentenceSnapshot,
    type DictionaryStatisticsRewatchSnapshot,
} from './model';
import {
    dictionaryTokenForGroupingKey,
    hasCardId,
    hasWaniKani,
    sentenceAveragesFromTotals,
    emptyStatusCounts,
    comprehensionFromStatusOccurrences,
    percent,
} from './counts';
import {
    evaluateSentenceSnapshot,
    sentenceTotals,
    buildSentenceBucketData,
    mergeProjectedStatuses,
    surfaceProjectedStatusesForGrouping,
} from './sentences';

function tokenStatusesForProjection(
    tokenKey: string,
    tokenSnapshot: ProcessedTokenSnapshot,
    dictionaryTokens: DictionaryStatisticsDictionaryTokens
) {
    const token = dictionaryTokenForGroupingKey(tokenKey, dictionaryTokens);
    return tokenSnapshot.externalCandidateStatuses ?? token?.externalCandidateStatuses ?? token?.statuses ?? [];
}

function sortAnkiCardIdsByDue(cardIds: number[], cardsInfo: DictionaryStatisticsSnapshot['anki']['cardsInfo']) {
    return [...cardIds].sort((left, right) => {
        const leftDue = cardsInfo[left]?.due ?? Number.POSITIVE_INFINITY;
        const rightDue = cardsInfo[right]?.due ?? Number.POSITIVE_INFINITY;
        return leftDue - rightDue || left - right;
    });
}

export function sortedUnknownAnkiCardIds(
    cardsStatus: DictionaryStatisticsSnapshot['anki']['cardsStatus'],
    cardsInfo: DictionaryStatisticsSnapshot['anki']['cardsInfo']
) {
    if (cardsStatus === undefined) return [];
    const unknownCards = Object.entries(cardsStatus).flatMap(([cardId, status]) =>
        status === TokenStatus.UNKNOWN ? [Number(cardId)] : []
    );
    return sortAnkiCardIdsByDue(unknownCards, cardsInfo);
}

interface UnknownAnkiCardsByDeck extends DictionaryStatisticsAnkiUnknownCardsByDeck {
    cardIds: number[];
}

export function groupUnknownAnkiCardIdsByDeck(
    cardIds: number[],
    cardsInfo: DictionaryStatisticsSnapshot['anki']['cardsInfo']
): UnknownAnkiCardsByDeck[] {
    const cardsByDeck = new Map<string, number[]>();
    for (const cardId of cardIds) {
        const deckName = cardsInfo[cardId]?.deckName;
        if (!deckName) continue;

        const deckCardIds = cardsByDeck.get(deckName);
        if (deckCardIds) deckCardIds.push(cardId);
        else cardsByDeck.set(deckName, [cardId]);
    }

    return Array.from(cardsByDeck.entries())
        .map(([deckName, cardIds]) => ({ deckName, cardIds, totalUnknownCards: cardIds.length }))
        .sort((left, right) => left.deckName.localeCompare(right.deckName));
}

function clampedProjectedAnkiUnknownCards(value: number | undefined, total: number) {
    const requestedCards = value ?? 0;
    return Number.isFinite(requestedCards) ? Math.max(0, Math.min(total, Math.floor(requestedCards))) : 0;
}

export function projectedUnknownAnkiCardIds(
    unknownAnkiCardsByDeck: UnknownAnkiCardsByDeck[],
    projection: DictionaryStatisticsRewatchProjection
) {
    return new Set(
        unknownAnkiCardsByDeck.flatMap(({ deckName, cardIds, totalUnknownCards }) => {
            const count = clampedProjectedAnkiUnknownCards(
                projection.ankiUnknownCardsByDeck?.[deckName],
                totalUnknownCards
            );
            return cardIds.slice(0, count);
        })
    );
}

interface ProjectionOptions {
    dictionaryTokens: DictionaryStatisticsDictionaryTokens;
    cardsInfo: DictionaryStatisticsSnapshot['anki']['cardsInfo'];
    dictionaryAnkiTreatSuspended: TokenStatus | 'NORMAL';
    ankiCardIds: Set<number>;
    ankiLearningOrAboveIsMature: boolean;
    waniKaniLevel?: number;
}

interface ProjectionData {
    projectedStatuses: Map<string, TokenStatus>;
    ankiDeckStats: DictionaryStatisticsAnkiDeckProjectionStats[];
    waniKaniStats?: DictionaryStatisticsWaniKaniProjectionStats;
}

function projectedByAnki(status: TokenStatusInfo, options: ProjectionOptions) {
    if (!hasCardId(status)) return false;
    return (
        options.ankiCardIds.has(status.cardId) ||
        (options.ankiLearningOrAboveIsMature && status.status >= TokenStatus.LEARNING)
    );
}

function projectedByWaniKani(status: TokenStatusInfo, waniKaniLevel: number | undefined) {
    return hasWaniKani(status) && waniKaniLevel !== undefined && status.waniKani.subjectLevel <= waniKaniLevel;
}

export function projectionData(
    tokenEntries: [string, ProcessedTokenSnapshot][],
    options: ProjectionOptions
): ProjectionData {
    const projectedStatuses = new Map<string, TokenStatus>();
    const deckCounts = new Map<string, { knownWords: number; totalWords: number }>();
    let waniKaniKnownWords = 0;
    let waniKaniTotalWords = 0;

    for (const [tokenKey, tokenSnapshot] of tokenEntries) {
        if (tokenSnapshot.ignored) continue;

        const statuses = tokenStatusesForProjection(tokenKey, tokenSnapshot, options.dictionaryTokens);
        if (
            statuses.some(
                (status) => projectedByAnki(status, options) || projectedByWaniKani(status, options.waniKaniLevel)
            )
        ) {
            projectedStatuses.set(tokenKey, Math.max(tokenSnapshot.status, fullyKnownTokenStatus) as TokenStatus);
        }

        const statusesByDeck = new Map<string, (TokenStatusInfo & { cardId: number })[]>();
        for (const status of statuses.filter(hasCardId)) {
            const deckName = options.cardsInfo[status.cardId]?.deckName;
            if (!deckName) continue;

            const deckStatuses = statusesByDeck.get(deckName) ?? [];
            deckStatuses.push(status);
            statusesByDeck.set(deckName, deckStatuses);
        }

        for (const [deckName, statuses] of statusesByDeck.entries()) {
            const status = statuses.some((status) => projectedByAnki(status, options))
                ? fullyKnownTokenStatus
                : getTokenStatus(statuses, options.dictionaryAnkiTreatSuspended);

            const counts = deckCounts.get(deckName) ?? { knownWords: 0, totalWords: 0 };
            counts.totalWords += 1;
            if (isTokenStatusKnown(status)) counts.knownWords += 1;
            deckCounts.set(deckName, counts);
        }

        const waniKaniStatuses = statuses.filter(hasWaniKani);
        if (!waniKaniStatuses.length) continue;

        const waniKaniStatus = waniKaniStatuses.some((status) => projectedByWaniKani(status, options.waniKaniLevel))
            ? fullyKnownTokenStatus
            : getTokenStatus(waniKaniStatuses, 'NORMAL');

        waniKaniTotalWords += 1;
        if (isTokenStatusKnown(waniKaniStatus)) waniKaniKnownWords += 1;
    }

    return {
        projectedStatuses,
        ankiDeckStats: Array.from(deckCounts.entries())
            .map(([deckName, counts]) => ({ deckName, ...counts }))
            .sort((left, right) => left.deckName.localeCompare(right.deckName)),
        waniKaniStats:
            waniKaniTotalWords > 0
                ? { level: options.waniKaniLevel, knownWords: waniKaniKnownWords, totalWords: waniKaniTotalWords }
                : undefined,
    };
}

function promoteTokenStatus(status: TokenStatus): TokenStatus {
    return Math.min(status + 1, fullyKnownTokenStatus) as TokenStatus;
}

function promoteProjectedStatuses(
    tokenEntries: [string, ProcessedTokenSnapshot][],
    projectedStatuses: Map<string, TokenStatus>
) {
    for (const [tokenKey, token] of tokenEntries) {
        if (token.ignored) continue;
        const currentStatus = projectedStatuses.get(tokenKey) ?? token.status;
        if (currentStatus <= TokenStatus.UNCOLLECTED || currentStatus >= fullyKnownTokenStatus) continue;
        projectedStatuses.set(tokenKey, promoteTokenStatus(currentStatus));
    }
}

function projectedRewatchSnapshot(
    rewatch: number,
    dictionaryKnownTokens: number,
    aggregateTokens: ProcessedTokenSnapshots,
    aggregateSentenceSnapshots: ProcessedSentenceSnapshot[],
    sentenceFilterTokens: ProcessedTokenSnapshots,
    sentenceFilterSnapshots: ProcessedSentenceSnapshot[],
    currentKnownTokens: number,
    consideredTokens: number,
    aggregateProjectedStatuses: Map<string, TokenStatus>,
    sentenceFilterProjectedStatuses: Map<string, TokenStatus>,
    projectionData: ProjectionData
): DictionaryStatisticsRewatchSnapshot {
    const tokenEntries = Array.from(aggregateTokens.entries());
    const evaluatedProjectedSentences = aggregateSentenceSnapshots.map((sentenceSnapshot) =>
        evaluateSentenceSnapshot(sentenceSnapshot, aggregateProjectedStatuses)
    );
    const evaluatedSentenceFilters = sentenceFilterSnapshots.map((sentenceSnapshot) =>
        evaluateSentenceSnapshot(sentenceSnapshot, sentenceFilterProjectedStatuses)
    );
    const projectedSentenceTotals = sentenceTotals(evaluatedProjectedSentences);
    const projectedSentenceBuckets = buildSentenceBucketData(evaluatedSentenceFilters, sentenceFilterTokens);
    const { averageWordsPerSentence, averageKnownWordsPerSentence } =
        sentenceAveragesFromTotals(projectedSentenceTotals);
    const projectedStatusCounts = emptyStatusCounts();
    let projectedKnownTokens = 0;

    for (const [tokenKey, token] of tokenEntries) {
        if (token.ignored) continue;
        const projectedStatus = Math.max(
            aggregateProjectedStatuses.get(tokenKey) ?? token.status,
            token.status
        ) as TokenStatus;
        const count = projectedStatusCounts.get(projectedStatus)!;
        count.numUnique += 1;
        count.numOccurrences += token.numOccurrences;
        if (isTokenStatusKnown(projectedStatus)) projectedKnownTokens += 1;
    }

    const comprehensionPercent = comprehensionFromStatusOccurrences(projectedStatusCounts);

    return {
        rewatch,
        numKnownTokens: projectedKnownTokens,
        numDictionaryKnownTokens: dictionaryKnownTokens + (projectedKnownTokens - currentKnownTokens),
        knownPercent: percent(projectedKnownTokens, consideredTokens),
        comprehensionPercent,
        averageWordsPerSentence,
        averageKnownWordsPerSentence,
        sentenceTotals: projectedSentenceTotals,
        statusCounts: projectedStatusCounts,
        sentenceBuckets: projectedSentenceBuckets,
        ankiDeckStats: projectionData.ankiDeckStats,
        waniKaniStats: projectionData.waniKaniStats,
    };
}

export function rewatchSnapshotsFromRaw(
    dictionaryKnownTokens: number,
    aggregateTokens: ProcessedTokenSnapshots,
    aggregateSentenceSnapshots: ProcessedSentenceSnapshot[],
    sentenceFilterTokens: ProcessedTokenSnapshots,
    sentenceFilterSnapshots: ProcessedSentenceSnapshot[],
    currentKnownTokens: number,
    consideredTokens: number,
    aggregateProjectionData: ProjectionData,
    sentenceFilterProjectionData: ProjectionData
): DictionaryStatisticsRewatchSnapshot[] {
    const tokenEntries = Array.from(sentenceFilterTokens.entries());
    const sentenceFilterProjectedStatuses = sentenceFilterProjectionData.projectedStatuses;
    const aggregateProjectedStatuses = () =>
        mergeProjectedStatuses(
            aggregateProjectionData.projectedStatuses,
            surfaceProjectedStatusesForGrouping(sentenceFilterSnapshots, sentenceFilterProjectedStatuses, 'lemma')
        );
    const rewatchSnapshots: DictionaryStatisticsRewatchSnapshot[] = [
        projectedRewatchSnapshot(
            0,
            dictionaryKnownTokens,
            aggregateTokens,
            aggregateSentenceSnapshots,
            sentenceFilterTokens,
            sentenceFilterSnapshots,
            currentKnownTokens,
            consideredTokens,
            aggregateProjectedStatuses(),
            sentenceFilterProjectedStatuses,
            aggregateProjectionData
        ),
    ];

    while (true) {
        promoteProjectedStatuses(tokenEntries, sentenceFilterProjectedStatuses);

        const tokensToPromote = new Set<string>();
        for (const sentenceSnapshot of sentenceFilterSnapshots) {
            const evaluated = evaluateSentenceSnapshot(sentenceSnapshot, sentenceFilterProjectedStatuses);
            const isIPlusOneUncollected =
                evaluated.numConsideredTokens > 0 && evaluated.numKnownTokens === evaluated.numConsideredTokens - 1;
            if (!isIPlusOneUncollected) continue;
            if (evaluated.uncollectedTokenKeys.length === 1 && evaluated.numUnknownTokens === 0) {
                tokensToPromote.add(evaluated.uncollectedTokenKeys[0]);
            }
        }
        if (!tokensToPromote.size) break;

        for (const tokenKey of Array.from(tokensToPromote).sort()) {
            const currentStatus =
                sentenceFilterProjectedStatuses.get(tokenKey) ?? sentenceFilterTokens.get(tokenKey)?.status;
            if (currentStatus !== undefined && currentStatus < fullyKnownTokenStatus) {
                sentenceFilterProjectedStatuses.set(
                    tokenKey,
                    Math.max(promoteTokenStatus(currentStatus), TokenStatus.LEARNING) as TokenStatus
                );
            }
        }

        rewatchSnapshots.push(
            projectedRewatchSnapshot(
                rewatchSnapshots.length,
                dictionaryKnownTokens,
                aggregateTokens,
                aggregateSentenceSnapshots,
                sentenceFilterTokens,
                sentenceFilterSnapshots,
                currentKnownTokens,
                consideredTokens,
                aggregateProjectedStatuses(),
                sentenceFilterProjectedStatuses,
                aggregateProjectionData
            )
        );
    }

    return rewatchSnapshots;
}
