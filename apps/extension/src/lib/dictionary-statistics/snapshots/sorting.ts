import {
    type DictionaryStatisticsSentenceBucketEntry,
    type DictionaryStatisticsSentenceSortDirection,
    type DictionaryStatisticsSentenceSort,
    type DictionaryStatisticsSentenceSortState,
    sortCategories,
    sortDirections,
    type DictionaryStatisticsSentenceUncollectedBucket,
    type DictionaryStatisticsSentenceDialogBucket,
    type DictionaryStatisticsSentenceBuckets,
    type DictionaryStatisticsTrackSnapshot,
} from './model';

function compareSentenceFrequency(
    left: DictionaryStatisticsSentenceBucketEntry,
    right: DictionaryStatisticsSentenceBucketEntry
) {
    const leftFrequency = left.lowestFrequency ?? Number.POSITIVE_INFINITY;
    const rightFrequency = right.lowestFrequency ?? Number.POSITIVE_INFINITY;
    return leftFrequency - rightFrequency;
}

function compareSentenceOccurrences(
    left: DictionaryStatisticsSentenceBucketEntry,
    right: DictionaryStatisticsSentenceBucketEntry
) {
    return left.highestOccurrences - right.highestOccurrences;
}

function compareSentenceComprehension(
    left: DictionaryStatisticsSentenceBucketEntry,
    right: DictionaryStatisticsSentenceBucketEntry
) {
    return left.comprehensionPercent - right.comprehensionPercent;
}

function compareSentenceIndex(
    left: DictionaryStatisticsSentenceBucketEntry,
    right: DictionaryStatisticsSentenceBucketEntry
) {
    return left.sentence.index - right.sentence.index;
}

function compareWithDirection(comparison: number, direction: DictionaryStatisticsSentenceSortDirection) {
    return direction === 'desc' ? -comparison : comparison;
}

function frequencyDirection(preferMostFrequent: boolean): DictionaryStatisticsSentenceSortDirection {
    return preferMostFrequent ? 'asc' : 'desc';
}

function countDirection(preferHighest: boolean): DictionaryStatisticsSentenceSortDirection {
    return preferHighest ? 'desc' : 'asc';
}

export function defaultDictionaryStatisticsSentenceSortDirection(sort: DictionaryStatisticsSentenceSort) {
    return sort === 'occurrences' || sort === 'comprehension' ? 'desc' : 'asc';
}

export function defaultDictionaryStatisticsSentenceSortState(
    sort: DictionaryStatisticsSentenceSort = 'index'
): DictionaryStatisticsSentenceSortState {
    return {
        sort,
        direction: defaultDictionaryStatisticsSentenceSortDirection(sort),
    };
}

export function nextDictionaryStatisticsSentenceSortCategory(
    current: DictionaryStatisticsSentenceSortState
): DictionaryStatisticsSentenceSortState {
    const index = sortCategories.findIndex((s) => s === current.sort);
    const nextSort = sortCategories[(index + 1) % sortCategories.length];
    return { sort: nextSort, direction: current.direction };
}

export function nextDictionaryStatisticsSentenceSortDirection(
    current: DictionaryStatisticsSentenceSortState
): DictionaryStatisticsSentenceSortState {
    const index = sortDirections.findIndex((d) => d === current.direction);
    const nextDirection = sortDirections[(index + 1) % sortDirections.length];
    return { sort: current.sort, direction: nextDirection };
}

export function statusSentenceBucketLabel(
    bucket: DictionaryStatisticsSentenceUncollectedBucket,
    uncollectedLabel: string
) {
    if (bucket.tokenCount > 1) return `${bucket.tokenCount}+ ${uncollectedLabel}`;
    return `${bucket.tokenCount} ${uncollectedLabel}`;
}

export function sentenceDialogBucketData(
    bucket: DictionaryStatisticsSentenceDialogBucket,
    sentenceBuckets: DictionaryStatisticsSentenceBuckets,
    labels: {
        knownSentencesLabel: string;
        uncollectedLabel: string;
        unknownLabel: string;
    }
) {
    if (bucket.kind === 'allKnown') {
        return {
            label: labels.knownSentencesLabel,
            entries: sentenceBuckets.allKnown.entries,
        };
    }

    if (bucket.kind === 'uncollected') {
        const uncollectedBucket = sentenceBuckets.uncollected[bucket.groupIndex];
        if (!uncollectedBucket) return;
        return {
            label: statusSentenceBucketLabel(uncollectedBucket, labels.uncollectedLabel),
            entries: uncollectedBucket.entries,
        };
    }

    const unknownBucket = sentenceBuckets.unknown[bucket.groupIndex];
    if (!unknownBucket) return;
    return {
        label: statusSentenceBucketLabel(unknownBucket, labels.unknownLabel),
        entries: unknownBucket.entries,
    };
}

export function selectedRewatchSnapshotForTrack(
    trackSnapshot: DictionaryStatisticsTrackSnapshot,
    selectedRewatchesByTrack: Record<number, number>
) {
    if (!trackSnapshot.rewatchSnapshots.length) return;
    const maxRewatch = trackSnapshot.rewatchSnapshots[trackSnapshot.rewatchSnapshots.length - 1].rewatch;
    const selectedRewatch = Math.min(selectedRewatchesByTrack[trackSnapshot.track] ?? 0, maxRewatch);
    return (
        trackSnapshot.rewatchSnapshots.find((rewatchSnapshot) => rewatchSnapshot.rewatch === selectedRewatch) ??
        trackSnapshot.rewatchSnapshots[0]
    );
}

export function sortDictionaryStatisticsSentenceBucketEntries(
    entries: DictionaryStatisticsSentenceBucketEntry[],
    sortState: DictionaryStatisticsSentenceSortState
) {
    const next = entries.slice();
    next.sort((left, right) => {
        if (sortState.sort === 'comprehension') {
            const comprehensionComparison = compareWithDirection(
                compareSentenceComprehension(left, right),
                sortState.direction
            );
            if (comprehensionComparison !== 0) return comprehensionComparison;

            const preferHighest = sortState.direction === 'desc';
            const frequencyComparison = compareWithDirection(
                compareSentenceFrequency(left, right),
                frequencyDirection(preferHighest)
            );
            if (frequencyComparison !== 0) return frequencyComparison;

            const occurrenceComparison = compareWithDirection(
                compareSentenceOccurrences(left, right),
                countDirection(preferHighest)
            );
            if (occurrenceComparison !== 0) return occurrenceComparison;

            return compareSentenceIndex(left, right);
        }

        if (sortState.sort === 'frequency') {
            const frequencyComparison = compareWithDirection(
                compareSentenceFrequency(left, right),
                sortState.direction
            );
            if (frequencyComparison !== 0) return frequencyComparison;

            const preferHighest = sortState.direction === 'asc';
            const comprehensionComparison = compareWithDirection(
                compareSentenceComprehension(left, right),
                countDirection(preferHighest)
            );
            if (comprehensionComparison !== 0) return comprehensionComparison;

            const occurrenceComparison = compareWithDirection(
                compareSentenceOccurrences(left, right),
                countDirection(preferHighest)
            );
            if (occurrenceComparison !== 0) return occurrenceComparison;

            return compareSentenceIndex(left, right);
        }

        if (sortState.sort === 'occurrences') {
            const occurrenceComparison = compareWithDirection(
                compareSentenceOccurrences(left, right),
                sortState.direction
            );
            if (occurrenceComparison !== 0) return occurrenceComparison;

            const preferHighest = sortState.direction === 'desc';
            const comprehensionComparison = compareWithDirection(
                compareSentenceComprehension(left, right),
                countDirection(preferHighest)
            );
            if (comprehensionComparison !== 0) return comprehensionComparison;

            const frequencyComparison = compareWithDirection(
                compareSentenceFrequency(left, right),
                frequencyDirection(preferHighest)
            );
            if (frequencyComparison !== 0) return frequencyComparison;

            return compareSentenceIndex(left, right);
        }

        const indexComparison = compareWithDirection(compareSentenceIndex(left, right), sortState.direction);
        if (indexComparison !== 0) return indexComparison;

        const frequencyComparison = compareWithDirection(compareSentenceFrequency(left, right), 'asc');
        if (frequencyComparison !== 0) return frequencyComparison;

        const occurrenceComparison = compareWithDirection(compareSentenceOccurrences(left, right), 'desc');
        if (occurrenceComparison !== 0) return occurrenceComparison;

        const comprehensionComparison = compareWithDirection(compareSentenceComprehension(left, right), 'desc');
        if (comprehensionComparison !== 0) return comprehensionComparison;

        return compareSentenceIndex(left, right);
    });
    return next;
}
