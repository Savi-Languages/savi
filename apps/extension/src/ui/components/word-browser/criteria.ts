import React from 'react';
import { DictionaryProvider, DictionaryTokenKey } from '@/lib/dictionary-db';
import {
    DictionaryTokenSource,
    DictionaryTrack,
    getFullyKnownTokenStatus,
    TokenState,
    TokenStatus,
} from '@/lib/settings';

export type SortField =
    | 'token'
    | 'lemmas'
    | 'source'
    | 'status'
    | 'states'
    | 'track'
    | 'cardIds'
    | 'noteIds'
    | 'suspended';
type SortDirection = 'asc' | 'desc';
export type MatchGroup = 0 | 1 | 2 | 3 | 4;
export type SuspendedFilter = 'all' | 'yes' | 'no' | 'mixed';
export type FilterMode = 'include' | 'exclude';
export type FilterPopoverKey =
    | 'search'
    | 'source'
    | 'status'
    | 'states'
    | 'track'
    | 'cardIds'
    | 'noteIds'
    | 'suspended';

export interface Props {
    open: boolean;
    dictionaryProvider: DictionaryProvider;
    activeProfile?: string;
    dictionaryTracks: DictionaryTrack[];
    supportsDictionaryWaniKani: boolean;
    onClose: () => void;
}

export interface SearchExpansion {
    exactTerms: string[];
    lemmaTerms: string[];
    yomitanErrors?: { track: number; message: string }[];
}

export interface TrackError {
    track: number;
    message: string;
}

export interface WordBrowserRow {
    tokenKey: DictionaryTokenKey;
    selectionKey: string;
    selectable: boolean;
    token: string;
    tokenSearchTerms: string[];
    lemmas: string[];
    lemmasDisplay: string;
    lemmaSearchTerms: string[];
    source: DictionaryTokenSource;
    sourceDisplay: string;
    status: TokenStatus;
    statusColor: string;
    states: TokenState[];
    statesDisplay: string;
    trackDisplay: string;
    trackSortValue: number;
    cardIds: number[];
    cardIdsDisplay: string;
    noteIds: number[];
    noteIdsDisplay: string;
    suspendedDisplay: string;
    suspendedFilterValue: SuspendedFilter;
    suspendedSortValue: number;
    suspendedColor?: string;
}

export interface ViewCriteria {
    searchQuery: string;
    selectedSourceFilters: Partial<Record<DictionaryTokenSource, FilterMode>>;
    selectedStatusFilters: Partial<Record<TokenStatus, FilterMode>>;
    selectedStateFilters: Partial<Record<TokenState, FilterMode>>;
    selectedTrackFilters: Partial<Record<number, FilterMode>>;
    cardIdFilter: string;
    noteIdFilter: string;
    suspendedFilter: SuspendedFilter;
    sortField: SortField;
    sortDirection: SortDirection;
}

type AutoRefreshViewCriteria = Pick<
    ViewCriteria,
    | 'searchQuery'
    | 'selectedSourceFilters'
    | 'selectedStatusFilters'
    | 'selectedStateFilters'
    | 'selectedTrackFilters'
    | 'cardIdFilter'
    | 'noteIdFilter'
    | 'suspendedFilter'
    | 'sortField'
    | 'sortDirection'
>;

export interface WordBrowserTableRowProps {
    row: WordBrowserRow;
    selected: boolean;
    onSelectRow: (selectionKey: string, options: { shiftKey: boolean }) => void;
    renderStatusLabel: (status: TokenStatus, color?: string) => React.ReactNode;
}

export type FilterModeValue = string | number;
type FilterMap<T extends FilterModeValue> = Partial<Record<T, FilterMode>>;
export type FilterCriteriaKey =
    | 'selectedSourceFilters'
    | 'selectedStatusFilters'
    | 'selectedStateFilters'
    | 'selectedTrackFilters';
export type FilterCriteriaValue<K extends FilterCriteriaKey> = ViewCriteria[K] extends FilterMap<infer T> ? T : never;
export type TextCriteriaKey = 'searchQuery' | 'cardIdFilter' | 'noteIdFilter';

export interface CyclingFilterListProps<T extends FilterModeValue> {
    title?: string;
    options: readonly T[];
    selectedFilters: FilterMap<T>;
    onToggle: (value: T) => void;
    renderMenuItemLabel: (value: T) => React.ReactNode;
}

export function matchesSearchTerm(searchTerms: string[], term: string) {
    return searchTerms.some((searchTerm) => searchTerm.includes(term));
}

export function hasExactSearchTermMatch(searchTerms: string[], term: string) {
    return searchTerms.includes(term);
}

export function nextFilterMode(currentMode?: FilterMode) {
    if (currentMode === undefined) return 'include' as const;
    if (currentMode === 'include') return 'exclude' as const;
    return undefined;
}

function cycleFilterMode<T extends FilterModeValue>(filters: FilterMap<T>, value: T): FilterMap<T> {
    const nextFilters = { ...filters };
    const nextMode = nextFilterMode(nextFilters[value]);

    if (nextMode === undefined) {
        delete nextFilters[value];
    } else {
        nextFilters[value] = nextMode;
    }

    return nextFilters;
}

export function renderFilterLabel(label: string, mode?: FilterMode) {
    return mode === 'exclude' ? `− ${label}` : label;
}

export function cycleViewCriteriaFilter<K extends FilterCriteriaKey>(
    criteria: ViewCriteria,
    key: K,
    value: FilterCriteriaValue<K>
): ViewCriteria {
    return {
        ...criteria,
        [key]: cycleFilterMode(criteria[key] as FilterMap<FilterCriteriaValue<K>>, value),
    } as ViewCriteria;
}

export function tokenKeyToString(key: DictionaryTokenKey) {
    return JSON.stringify(key);
}

export function compareValues(lhs: string | number, rhs: string | number) {
    if (typeof lhs === 'number' && typeof rhs === 'number') return lhs - rhs;
    return String(lhs).localeCompare(String(rhs), undefined, { sensitivity: 'base', numeric: true });
}

export function dedupeNumbers(values: number[]) {
    return Array.from(new Set(values)).sort((lhs, rhs) => lhs - rhs);
}

export function formatList(values: Array<string | number>) {
    return values.join(' · ');
}

export function errorMessage(error: unknown) {
    return error instanceof Error ? error.message : String(error);
}

export function dedupedTrackErrors(errors: TrackError[]) {
    return Array.from(new Map(errors.map((error) => [`${error.track}:${error.message}`, error])).values());
}

export function filterableTokenStatuses() {
    const statuses: TokenStatus[] = [];
    for (let status = getFullyKnownTokenStatus(); status >= TokenStatus.UNCOLLECTED; --status) {
        statuses.push(status as TokenStatus);
    }
    return statuses;
}

export function filterableTokenSources(supportsDictionaryWaniKani: boolean) {
    const sources = [
        DictionaryTokenSource.LOCAL,
        DictionaryTokenSource.ANKI_WORD,
        DictionaryTokenSource.WANIKANI,
        DictionaryTokenSource.ANKI_SENTENCE,
    ] as DictionaryTokenSource[];
    if (!supportsDictionaryWaniKani) sources.splice(sources.indexOf(DictionaryTokenSource.WANIKANI), 1);
    return sources;
}

export const FILTERABLE_STATES: readonly TokenState[] = [TokenState.IGNORED];

export function defaultViewCriteria(): ViewCriteria {
    return {
        searchQuery: '',
        selectedSourceFilters: {},
        selectedStatusFilters: {},
        selectedStateFilters: {},
        selectedTrackFilters: {},
        cardIdFilter: '',
        noteIdFilter: '',
        suspendedFilter: 'all',
        sortField: 'token',
        sortDirection: 'asc',
    };
}

export function autoRefreshViewCriteria(viewCriteria: ViewCriteria): AutoRefreshViewCriteria {
    return {
        searchQuery: viewCriteria.searchQuery,
        selectedSourceFilters: viewCriteria.selectedSourceFilters,
        selectedStatusFilters: viewCriteria.selectedStatusFilters,
        selectedStateFilters: viewCriteria.selectedStateFilters,
        selectedTrackFilters: viewCriteria.selectedTrackFilters,
        cardIdFilter: viewCriteria.cardIdFilter,
        noteIdFilter: viewCriteria.noteIdFilter,
        suspendedFilter: viewCriteria.suspendedFilter,
        sortField: viewCriteria.sortField,
        sortDirection: viewCriteria.sortDirection,
    };
}

export function autoRefreshCriteriaEqual(lhs: AutoRefreshViewCriteria, rhs: AutoRefreshViewCriteria) {
    return (
        lhs.searchQuery === rhs.searchQuery &&
        lhs.cardIdFilter === rhs.cardIdFilter &&
        lhs.noteIdFilter === rhs.noteIdFilter &&
        lhs.suspendedFilter === rhs.suspendedFilter &&
        lhs.sortField === rhs.sortField &&
        lhs.sortDirection === rhs.sortDirection &&
        Object.keys(lhs.selectedTrackFilters).length === Object.keys(rhs.selectedTrackFilters).length &&
        Object.keys(lhs.selectedTrackFilters).every(
            (track) => lhs.selectedTrackFilters[Number(track)] === rhs.selectedTrackFilters[Number(track)]
        ) &&
        filterableTokenSources(true).every(
            (source) => lhs.selectedSourceFilters[source] === rhs.selectedSourceFilters[source]
        ) &&
        filterableTokenStatuses().every(
            (status) => lhs.selectedStatusFilters[status] === rhs.selectedStatusFilters[status]
        ) &&
        FILTERABLE_STATES.every((state) => lhs.selectedStateFilters[state] === rhs.selectedStateFilters[state])
    );
}

export function applyAutoRefreshViewCriteria(
    currentViewCriteria: ViewCriteria,
    nextAutoRefreshCriteria: AutoRefreshViewCriteria
): ViewCriteria {
    return {
        ...currentViewCriteria,
        ...nextAutoRefreshCriteria,
    };
}

export const textFilterAutoRefreshDelayMs = 500;
export const multiSelectAutoRefreshDelayMs = 300;
export const singleSelectAutoRefreshDelayMs = 0;
export const allPageSize = -1;
export const pageSizeOptions = [10, 100, 1000, 10000, allPageSize] as const;
