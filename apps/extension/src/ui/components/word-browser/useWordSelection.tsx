import { useCallback, useEffect, useMemo, useRef } from 'react';
import { DictionaryTokenSource } from '@/lib/settings';
import {
    type WordBrowserRow,
    type MatchGroup,
    hasExactSearchTermMatch,
    matchesSearchTerm,
    compareValues,
    allPageSize,
} from './criteria';
import { useWordSearch } from './useWordSearch';
import { useDictionaryRows } from './useDictionaryRows';

export function useWordSelection(
    {
        appliedViewCriteria,
        filterableSources,
        filterStatusOptions,
        filterableStates,
        searchExpansion,
        setSelectedRowKeys,
        pageSize,
        currentPage,
        setCurrentPage,
        tableContainerRef,
        selectedRowKeys,
        selectionAnchorKeyRef,
    }: ReturnType<typeof useWordSearch>,
    { trackFilterOptions, rows }: ReturnType<typeof useDictionaryRows>
) {
    const visibleRows = useMemo<WordBrowserRow[]>(() => {
        const cardIdFilterTerms = appliedViewCriteria.cardIdFilter.split(/\D+/).filter((value) => value.length);
        const noteIdFilterTerms = appliedViewCriteria.noteIdFilter.split(/\D+/).filter((value) => value.length);
        const includedTrackFilters = trackFilterOptions
            .map((option) => option.value)
            .filter((trackValue) => appliedViewCriteria.selectedTrackFilters[trackValue] === 'include');
        const excludedTrackFilters = trackFilterOptions
            .map((option) => option.value)
            .filter((trackValue) => appliedViewCriteria.selectedTrackFilters[trackValue] === 'exclude');
        const includedSourceFilters = filterableSources.filter(
            (source) => appliedViewCriteria.selectedSourceFilters[source] === 'include'
        );
        const excludedSourceFilters = filterableSources.filter(
            (source) => appliedViewCriteria.selectedSourceFilters[source] === 'exclude'
        );
        const includedStatusFilters = filterStatusOptions.filter(
            (status) => appliedViewCriteria.selectedStatusFilters[status] === 'include'
        );
        const excludedStatusFilters = filterStatusOptions.filter(
            (status) => appliedViewCriteria.selectedStatusFilters[status] === 'exclude'
        );
        const includedStateFilters = filterableStates.filter(
            (state) => appliedViewCriteria.selectedStateFilters[state] === 'include'
        );
        const excludedStateFilters = filterableStates.filter(
            (state) => appliedViewCriteria.selectedStateFilters[state] === 'exclude'
        );

        const filtered = rows.filter((row) => {
            if (includedSourceFilters.length > 0 && !includedSourceFilters.includes(row.source)) return false;
            if (excludedSourceFilters.includes(row.source)) return false;
            if (includedStatusFilters.length > 0 && !includedStatusFilters.includes(row.status)) return false;
            if (excludedStatusFilters.includes(row.status)) return false;
            if (includedStateFilters.some((state) => !row.states.includes(state))) return false;
            if (excludedStateFilters.some((state) => row.states.includes(state))) return false;
            if (includedTrackFilters.length > 0 && !includedTrackFilters.includes(row.trackSortValue)) return false;
            if (excludedTrackFilters.includes(row.trackSortValue)) return false;
            if (appliedViewCriteria.suspendedFilter !== 'all') {
                if (
                    row.source === DictionaryTokenSource.ANKI_WORD ||
                    row.source === DictionaryTokenSource.ANKI_SENTENCE
                ) {
                    if (row.suspendedFilterValue !== appliedViewCriteria.suspendedFilter) return false;
                } else {
                    if (appliedViewCriteria.suspendedFilter !== 'no') return false;
                }
            }
            if (cardIdFilterTerms.length && !cardIdFilterTerms.some((term) => row.cardIdsDisplay.includes(term))) {
                return false;
            }
            if (noteIdFilterTerms.length && !noteIdFilterTerms.some((term) => row.noteIdsDisplay.includes(term))) {
                return false;
            }
            return true;
        });

        const exactTerms = searchExpansion.exactTerms;
        const lemmaTerms = searchExpansion.lemmaTerms;
        const hasSearch = exactTerms.length > 0 || lemmaTerms.length > 0;
        const matchGroups = new Map<string, MatchGroup>();

        if (!hasSearch) {
            for (const row of filtered) matchGroups.set(row.selectionKey, 0);
        } else {
            const exactTokenRows: WordBrowserRow[] = [];
            const exactRows: WordBrowserRow[] = [];
            const lemmaRows: WordBrowserRow[] = [];
            const remainder: WordBrowserRow[] = [];

            for (const row of filtered) {
                const matchesExactToken = exactTerms.some((term) =>
                    hasExactSearchTermMatch(row.tokenSearchTerms, term)
                );
                if (matchesExactToken) {
                    exactTokenRows.push(row);
                    continue;
                }

                const matchesExact = exactTerms.some(
                    (term) =>
                        matchesSearchTerm(row.tokenSearchTerms, term) || matchesSearchTerm(row.lemmaSearchTerms, term)
                );
                if (matchesExact) {
                    exactRows.push(row);
                } else {
                    remainder.push(row);
                }
            }

            const exactLemmaSet = new Set([...exactTokenRows, ...exactRows].flatMap((row) => row.lemmaSearchTerms));
            const trailingRows: WordBrowserRow[] = [];

            for (const row of remainder) {
                const matchesLemma = lemmaTerms.some(
                    (term) =>
                        matchesSearchTerm(row.tokenSearchTerms, term) || matchesSearchTerm(row.lemmaSearchTerms, term)
                );
                if (matchesLemma) {
                    lemmaRows.push(row);
                    continue;
                }

                const sharesLemma = row.lemmaSearchTerms.some((lemma) => exactLemmaSet.has(lemma));
                if (sharesLemma) trailingRows.push(row);
            }

            for (const row of exactTokenRows) matchGroups.set(row.selectionKey, 0);
            for (const row of exactRows) matchGroups.set(row.selectionKey, 1);
            for (const row of lemmaRows) matchGroups.set(row.selectionKey, 2);
            for (const row of trailingRows) matchGroups.set(row.selectionKey, 3);
        }

        const sorted = filtered
            .filter((row) => matchGroups.has(row.selectionKey))
            .sort((lhs, rhs) => {
                const matchDiff = (matchGroups.get(lhs.selectionKey) ?? 4) - (matchGroups.get(rhs.selectionKey) ?? 4);
                if (matchDiff !== 0) return matchDiff;

                let valueDiff = 0;
                switch (appliedViewCriteria.sortField) {
                    case 'token':
                        valueDiff = compareValues(lhs.token, rhs.token);
                        break;
                    case 'lemmas':
                        valueDiff = compareValues(lhs.lemmasDisplay, rhs.lemmasDisplay);
                        break;
                    case 'source':
                        valueDiff = compareValues(lhs.sourceDisplay, rhs.sourceDisplay);
                        break;
                    case 'status':
                        valueDiff = compareValues(lhs.status, rhs.status);
                        break;
                    case 'states':
                        valueDiff = compareValues(lhs.statesDisplay, rhs.statesDisplay);
                        break;
                    case 'track':
                        valueDiff = compareValues(lhs.trackSortValue, rhs.trackSortValue);
                        break;
                    case 'cardIds':
                        valueDiff = compareValues(lhs.cardIdsDisplay, rhs.cardIdsDisplay);
                        break;
                    case 'noteIds':
                        valueDiff = compareValues(lhs.noteIdsDisplay, rhs.noteIdsDisplay);
                        break;
                    case 'suspended':
                        valueDiff = compareValues(lhs.suspendedSortValue, rhs.suspendedSortValue);
                        break;
                }

                if (valueDiff === 0) valueDiff = compareValues(lhs.token, rhs.token);
                return appliedViewCriteria.sortDirection === 'asc' ? valueDiff : -valueDiff;
            });

        return sorted;
    }, [
        appliedViewCriteria,
        filterStatusOptions,
        filterableSources,
        filterableStates,
        rows,
        searchExpansion,
        trackFilterOptions,
    ]);

    useEffect(() => {
        const visibleKeySet = new Set(visibleRows.filter((row) => row.selectable).map((row) => row.selectionKey));
        setSelectedRowKeys((current) => {
            const next = new Set(Array.from(current).filter((key) => visibleKeySet.has(key)));
            return next.size === current.size ? current : next;
        });
    }, [visibleRows]);

    const pageCount = useMemo(
        () => (pageSize === allPageSize ? 1 : Math.max(1, Math.ceil(visibleRows.length / pageSize))),
        [pageSize, visibleRows.length]
    );
    const clampedCurrentPage = Math.min(currentPage, pageCount - 1);
    const pagedVisibleRows = useMemo(() => {
        if (pageSize === allPageSize) return visibleRows;

        const start = clampedCurrentPage * pageSize;
        return visibleRows.slice(start, start + pageSize);
    }, [clampedCurrentPage, pageSize, visibleRows]);
    const pagedVisibleSelectableRows = useMemo(
        () => pagedVisibleRows.filter((row) => row.selectable),
        [pagedVisibleRows]
    );
    const visibleSelectableRows = useMemo(() => visibleRows.filter((row) => row.selectable), [visibleRows]);
    const pagedVisibleSelectableRowsRef = useRef(pagedVisibleSelectableRows);

    useEffect(() => {
        if (currentPage !== clampedCurrentPage) {
            setCurrentPage(clampedCurrentPage);
        }
    }, [clampedCurrentPage, currentPage]);

    useEffect(() => {
        tableContainerRef.current?.scrollTo({ top: 0 });
    }, [clampedCurrentPage]);

    useEffect(() => {
        pagedVisibleSelectableRowsRef.current = pagedVisibleSelectableRows;
    }, [pagedVisibleSelectableRows]);

    const selectedCount = selectedRowKeys.size;
    const allVisibleSelected =
        pagedVisibleSelectableRows.length > 0 &&
        pagedVisibleSelectableRows.every((row) => selectedRowKeys.has(row.selectionKey));
    const partiallyVisibleSelected =
        pagedVisibleSelectableRows.some((row) => selectedRowKeys.has(row.selectionKey)) && !allVisibleSelected;

    const selectedRows = useMemo(
        () => visibleSelectableRows.filter((row) => selectedRowKeys.has(row.selectionKey)),
        [selectedRowKeys, visibleSelectableRows]
    );

    const goToPage = useCallback(
        (page: number) => {
            const nextPage = Math.max(0, Math.min(page, pageCount - 1));
            setCurrentPage(nextPage);
        },
        [pageCount]
    );

    const handleSelectRow = useCallback((selectionKey: string, { shiftKey }: { shiftKey: boolean }) => {
        const visibleSelectionKeys = pagedVisibleSelectableRowsRef.current.map((row) => row.selectionKey);
        const preserveExisting = true;

        setSelectedRowKeys((current) => {
            const clickedIndex = visibleSelectionKeys.indexOf(selectionKey);
            if (clickedIndex === -1) return current;

            if (shiftKey) {
                const anchorKey = selectionAnchorKeyRef.current ?? selectionKey;
                const anchorIndex = visibleSelectionKeys.indexOf(anchorKey);

                if (anchorIndex !== -1) {
                    const [start, end] =
                        anchorIndex <= clickedIndex ? [anchorIndex, clickedIndex] : [clickedIndex, anchorIndex];
                    const next = preserveExisting ? new Set(current) : new Set<string>();
                    for (let index = start; index <= end; ++index) next.add(visibleSelectionKeys[index]);
                    return next;
                }
            }

            if (preserveExisting) {
                const next = new Set(current);
                if (next.has(selectionKey)) next.delete(selectionKey);
                else next.add(selectionKey);
                return next;
            }

            return new Set([selectionKey]);
        });

        selectionAnchorKeyRef.current = selectionKey;
    }, []);

    const toggleSelectAllVisible = useCallback(() => {
        setSelectedRowKeys((current) => {
            if (pagedVisibleSelectableRows.every((row) => current.has(row.selectionKey))) {
                return new Set(
                    Array.from(current).filter(
                        (key) => !pagedVisibleSelectableRows.some((row) => row.selectionKey === key)
                    )
                );
            }
            const next = new Set(current);
            for (const row of pagedVisibleSelectableRows) next.add(row.selectionKey);
            return next;
        });
    }, [pagedVisibleSelectableRows]);
    return {
        selectedRows,
        allVisibleSelected,
        partiallyVisibleSelected,
        toggleSelectAllVisible,
        pagedVisibleSelectableRows,
        pagedVisibleRows,
        handleSelectRow,
        visibleRows,
        pageCount,
        clampedCurrentPage,
        goToPage,
        selectedCount,
    };
}
