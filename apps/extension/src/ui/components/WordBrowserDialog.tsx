import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import Alert from '@mui/material/Alert';
import Badge from '@mui/material/Badge';
import Button from '@mui/material/Button';
import Checkbox from '@mui/material/Checkbox';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import IconButton from '@mui/material/IconButton';
import InputAdornment from '@mui/material/InputAdornment';
import ListItemText from '@mui/material/ListItemText';
import Paper from '@mui/material/Paper';
import Popover from '@mui/material/Popover';
import Radio from '@mui/material/Radio';
import RadioGroup from '@mui/material/RadioGroup';
import Stack from '@mui/material/Stack';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableContainer from '@mui/material/TableContainer';
import TableHead from '@mui/material/TableHead';
import TableRow from '@mui/material/TableRow';
import TableSortLabel from '@mui/material/TableSortLabel';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import FormControlLabel from '@mui/material/FormControlLabel';
import CloseIcon from '@mui/icons-material/Close';
import FilterListIcon from '@mui/icons-material/FilterList';
import RefreshIcon from '@mui/icons-material/Refresh';
import useMediaQuery from '@mui/material/useMediaQuery';
import { useTheme } from '@mui/material/styles';
import {
    DictionaryAnkiCardRecord,
    DictionaryRecordsResult,
    DictionaryTokenKey,
    DictionaryWaniKaniAssignmentRecordWithStatus,
    LOCAL_TOKEN_TRACK,
    DictionaryRecordUpdateInput,
    TokenStatusInfo,
} from '@/lib/dictionary-db';
import { ApplyStrategy, DictionaryTokenSource, DictionaryTrack, TokenState, TokenStatus } from '@/lib/settings';
import { getTokenStatus, normalizedLookupTerms } from '@/lib/util';
import { Yomitan } from '@/lib/yomitan';
import DialogToolbar from './DialogToolbar';
import {
    type Props,
    type TrackError,
    filterableTokenSources,
    FILTERABLE_STATES,
    filterableTokenStatuses,
    type ViewCriteria,
    defaultViewCriteria,
    type SearchExpansion,
    type FilterPopoverKey,
    autoRefreshViewCriteria,
    type TextCriteriaKey,
    textFilterAutoRefreshDelayMs,
    singleSelectAutoRefreshDelayMs,
    type FilterCriteriaKey,
    type FilterCriteriaValue,
    multiSelectAutoRefreshDelayMs,
    cycleViewCriteriaFilter,
    errorMessage,
    autoRefreshCriteriaEqual,
    applyAutoRefreshViewCriteria,
    dedupedTrackErrors,
    renderFilterLabel,
    dedupeNumbers,
    type SuspendedFilter,
    formatList,
    tokenKeyToString,
    type WordBrowserRow,
    type MatchGroup,
    hasExactSearchTermMatch,
    matchesSearchTerm,
    compareValues,
    allPageSize,
    type SortField,
} from './word-browser/criteria';
import { WordBrowserTableRow, FilterHeading, CyclingFilterList, PageSelector } from './word-browser/TableControls';
import { BulkUpdateDialog } from './word-browser/BulkUpdateDialog';

export default function WordBrowserDialog({
    open,
    dictionaryProvider,
    activeProfile,
    dictionaryTracks,
    supportsDictionaryWaniKani,
    onClose,
}: Props) {
    const { t } = useTranslation();
    const theme = useTheme();
    const fullScreen = useMediaQuery(theme.breakpoints.down('md'));
    const defaultDictionaryTrack = dictionaryTracks[0];
    const yomitans = useMemo(
        () => dictionaryTracks.map((dictionaryTrack) => new Yomitan(dictionaryTrack)),
        [dictionaryTracks]
    );
    const yomitanVersionPromiseRef = useRef<Promise<TrackError[]> | undefined>(undefined);
    const filterableSources = useMemo(
        () => filterableTokenSources(supportsDictionaryWaniKani),
        [supportsDictionaryWaniKani]
    );
    const filterableStates = FILTERABLE_STATES;
    const filterStatusOptions = useMemo(() => filterableTokenStatuses(), []);
    const [records, setRecords] = useState<DictionaryRecordsResult>({
        tokenRecords: [],
        ankiCardRecords: {},
        waniKaniSubjectRecords: {},
        waniKaniAssignmentRecords: {},
    });
    const [loading, setLoading] = useState(false);
    const [mutating, setMutating] = useState(false);
    const [loadError, setLoadError] = useState<string>();
    const [draftViewCriteria, setDraftViewCriteria] = useState<ViewCriteria>(() => defaultViewCriteria());
    const [appliedViewCriteria, setAppliedViewCriteria] = useState<ViewCriteria>(() => defaultViewCriteria());
    const [searchExpansion, setSearchExpansion] = useState<SearchExpansion>({ exactTerms: [], lemmaTerms: [] });
    const [searchExpansionRefreshToken, setSearchExpansionRefreshToken] = useState(0);
    const [selectedRowKeys, setSelectedRowKeys] = useState<Set<string>>(new Set());
    const [openFilterPopover, setOpenFilterPopover] = useState<{ key: FilterPopoverKey; anchorEl: HTMLElement }>();
    const [pendingAutoRefreshDelayMs, setPendingAutoRefreshDelayMs] = useState<number>();
    const [pageSize, setPageSize] = useState<number>(100);
    const [currentPage, setCurrentPage] = useState(0);
    const [bulkUpdateDialogOpen, setBulkUpdateDialogOpen] = useState(false);
    const loadRequestIdRef = useRef(0);
    const selectionAnchorKeyRef = useRef<string | undefined>(undefined);
    const tableContainerRef = useRef<HTMLDivElement | null>(null);
    const draftAutoRefreshCriteria = useMemo(() => autoRefreshViewCriteria(draftViewCriteria), [draftViewCriteria]);
    const appliedAutoRefreshCriteria = useMemo(
        () => autoRefreshViewCriteria(appliedViewCriteria),
        [appliedViewCriteria]
    );

    const updateDraftViewCriteria = useCallback((delayMs: number, updater: (current: ViewCriteria) => ViewCriteria) => {
        setPendingAutoRefreshDelayMs(delayMs);
        setDraftViewCriteria(updater);
    }, []);

    const updateDraftTextCriteria = useCallback(
        (key: TextCriteriaKey, value: string, delayMs = textFilterAutoRefreshDelayMs) => {
            updateDraftViewCriteria(delayMs, (current) => ({
                ...current,
                [key]: value,
            }));
        },
        [updateDraftViewCriteria]
    );

    const clearDraftTextCriteria = useCallback(
        (key: TextCriteriaKey) => updateDraftTextCriteria(key, '', singleSelectAutoRefreshDelayMs),
        [updateDraftTextCriteria]
    );

    const cycleFilter = useCallback(
        <K extends FilterCriteriaKey>(key: K, value: FilterCriteriaValue<K>) => {
            updateDraftViewCriteria(multiSelectAutoRefreshDelayMs, (current) =>
                cycleViewCriteriaFilter(current, key, value)
            );
        },
        [updateDraftViewCriteria]
    );

    const loadRecords = useCallback(
        async (viewCriteria: ViewCriteria) => {
            const requestId = ++loadRequestIdRef.current;
            setPendingAutoRefreshDelayMs(undefined);
            setAppliedViewCriteria(viewCriteria);
            yomitanVersionPromiseRef.current = undefined;
            setSearchExpansionRefreshToken((current) => current + 1);
            setLoading(true);
            setLoadError(undefined);
            try {
                const nextRecords = await dictionaryProvider.getRecords(activeProfile, undefined);
                if (requestId !== loadRequestIdRef.current) return;
                setRecords(nextRecords);
            } catch (error) {
                if (requestId !== loadRequestIdRef.current) return;
                setLoadError(errorMessage(error));
            } finally {
                if (requestId !== loadRequestIdRef.current) return;
                setLoading(false);
            }
        },
        [dictionaryProvider, activeProfile]
    );

    useEffect(() => {
        if (!open) return;
        const initialViewCriteria = defaultViewCriteria();
        setDraftViewCriteria(initialViewCriteria);
        setSelectedRowKeys(new Set());
        setOpenFilterPopover(undefined);
        setPageSize(100);
        setCurrentPage(0);
        selectionAnchorKeyRef.current = undefined;
        void loadRecords(initialViewCriteria);
    }, [loadRecords, open]);

    useEffect(() => {
        if (!open || autoRefreshCriteriaEqual(appliedAutoRefreshCriteria, draftAutoRefreshCriteria)) return;
        if (pendingAutoRefreshDelayMs === undefined) return;
        const timeoutId = setTimeout(() => {
            setAppliedViewCriteria((current) => {
                const currentAutoRefreshCriteria = autoRefreshViewCriteria(current);
                if (autoRefreshCriteriaEqual(currentAutoRefreshCriteria, draftAutoRefreshCriteria)) return current;
                return applyAutoRefreshViewCriteria(current, draftAutoRefreshCriteria);
            });
            setPendingAutoRefreshDelayMs(undefined);
        }, pendingAutoRefreshDelayMs);
        return () => clearTimeout(timeoutId);
    }, [appliedAutoRefreshCriteria, draftAutoRefreshCriteria, open, pendingAutoRefreshDelayMs]);

    useEffect(() => {
        if (open) return;
        loadRequestIdRef.current += 1;
        const initialViewCriteria = defaultViewCriteria();
        setRecords({
            tokenRecords: [],
            ankiCardRecords: {},
            waniKaniSubjectRecords: {},
            waniKaniAssignmentRecords: {},
        });
        setLoading(false);
        setDraftViewCriteria(initialViewCriteria);
        setAppliedViewCriteria(initialViewCriteria);
        setSelectedRowKeys(new Set());
        setLoadError(undefined);
        setSearchExpansion({ exactTerms: [], lemmaTerms: [] });
        setOpenFilterPopover(undefined);
        setPageSize(100);
        setCurrentPage(0);
        selectionAnchorKeyRef.current = undefined;
        setPendingAutoRefreshDelayMs(undefined);
    }, [open]);

    const ensureYomitanVersion = useCallback(async () => {
        if (yomitanVersionPromiseRef.current) return yomitanVersionPromiseRef.current;
        const versionPromise = Promise.allSettled(yomitans.map((yomitan) => yomitan.version())).then((results) =>
            dedupedTrackErrors(
                results.flatMap((result, track) =>
                    result.status === 'rejected' ? [{ track, message: errorMessage(result.reason) }] : []
                )
            )
        );
        yomitanVersionPromiseRef.current = versionPromise;
        return versionPromise;
    }, [yomitans]);

    useEffect(() => {
        yomitanVersionPromiseRef.current = undefined;
    }, [yomitans]);

    const statusColorForTrack = useCallback((dictionaryTrack: DictionaryTrack | undefined, status: TokenStatus) => {
        const config = dictionaryTrack?.dictionaryTokenStatusConfig[status] ?? {
            color: '#9E9E9E',
            alpha: 'FF',
            display: true,
        };
        return `${config.color}${config.alpha}`;
    }, []);

    const dictionaryTrackForTrackValue = useCallback(
        (trackValue: number) =>
            trackValue === LOCAL_TOKEN_TRACK ? defaultDictionaryTrack : dictionaryTracks[trackValue - 1],
        [defaultDictionaryTrack, dictionaryTracks]
    );

    const statusColorForTrackValue = useCallback(
        (trackValue: number, status: TokenStatus) =>
            statusColorForTrack(dictionaryTrackForTrackValue(trackValue), status),
        [dictionaryTrackForTrackValue, statusColorForTrack]
    );

    const statusColorForTrackValues = useCallback(
        (trackValues: number[], status: TokenStatus) => {
            const colors = Array.from(
                new Set(trackValues.map((trackValue) => statusColorForTrackValue(trackValue, status)))
            );
            return colors.length === 1 ? colors[0] : undefined;
        },
        [statusColorForTrackValue]
    );

    const tokenizeAcrossTracks = useCallback(
        async (queryForm: string) => {
            const terms = new Set<string>();
            const errors: TrackError[] = [];
            const results = await Promise.allSettled(yomitans.map((yomitan) => yomitan.tokenize(queryForm)));

            for (const [track, result] of results.entries()) {
                if (result.status === 'rejected') {
                    errors.push({ track, message: errorMessage(result.reason) });
                    continue;
                }

                for (const tokenParts of result.value) {
                    const tokenText = tokenParts
                        .map((part) => part.text)
                        .join('')
                        .trim();
                    if (tokenText.length) terms.add(tokenText);
                }
            }

            return { terms: Array.from(terms), errors: dedupedTrackErrors(errors) };
        },
        [yomitans]
    );

    const lemmatizeAcrossTracks = useCallback(
        async (term: string) => {
            const lemmas = new Set<string>();
            const errors: TrackError[] = [];
            const results = await Promise.allSettled(yomitans.map((yomitan) => yomitan.lemmatize(term)));

            for (const [track, result] of results.entries()) {
                if (result.status === 'rejected') {
                    errors.push({ track, message: errorMessage(result.reason) });
                    continue;
                }

                for (const lemma of result.value ?? []) {
                    for (const normalizedLemma of normalizedLookupTerms(lemma)) {
                        lemmas.add(normalizedLemma);
                    }
                }
            }

            return { lemmas: Array.from(lemmas), errors: dedupedTrackErrors(errors) };
        },
        [yomitans]
    );

    useEffect(() => {
        if (!open) return;
        void ensureYomitanVersion();
    }, [ensureYomitanVersion, open]);

    const renderStatusLabel = useCallback(
        (status: TokenStatus, color?: string) => (
            <Typography component="span" sx={{ color, fontWeight: 500 }}>
                {t(`settings.dictionaryTokenStatus${status}`)}
            </Typography>
        ),
        [t]
    );

    useEffect(() => {
        if (!open) return;
        const trimmed = appliedViewCriteria.searchQuery.trim();
        if (!trimmed.length) {
            setSearchExpansion({ exactTerms: [], lemmaTerms: [] });
            return;
        }
        void (async () => {
            const queryForms = Array.from(new Set([trimmed])).filter((queryForm) => queryForm.length);
            const errors: TrackError[] = [...(await ensureYomitanVersion())];

            for (const queryForm of [...queryForms]) {
                const { terms, errors: tokenizeErrors } = await tokenizeAcrossTracks(queryForm);
                errors.push(...tokenizeErrors);
                for (const tokenText of terms) {
                    if (!queryForms.includes(tokenText)) queryForms.push(tokenText);
                }
            }

            const lemmaTerms = new Set<string>();
            for (const exactTerm of queryForms) {
                const { lemmas, errors: lemmaErrors } = await lemmatizeAcrossTracks(exactTerm);
                errors.push(...lemmaErrors);
                for (const lemma of lemmas) lemmaTerms.add(lemma);
            }

            setSearchExpansion({
                exactTerms: normalizedLookupTerms(...queryForms),
                lemmaTerms: Array.from(lemmaTerms),
                yomitanErrors: dedupedTrackErrors(errors),
            });
        })();
    }, [
        appliedViewCriteria.searchQuery,
        dictionaryTracks,
        ensureYomitanVersion,
        lemmatizeAcrossTracks,
        open,
        searchExpansionRefreshToken,
        tokenizeAcrossTracks,
    ]);

    const visibleYomitanError = useMemo(() => {
        const tracksWithDbEntries = new Set(
            records.tokenRecords.filter((record) => record.track !== LOCAL_TOKEN_TRACK).map((record) => record.track)
        );
        const relevantErrors = (searchExpansion.yomitanErrors ?? []).filter((error) =>
            tracksWithDbEntries.has(error.track)
        );
        if (!relevantErrors.length) return;

        return dedupedTrackErrors(relevantErrors)
            .map(({ track, message }) => `${t('settings.subtitleTrackChoice', { trackNumber: track + 1 })}: ${message}`)
            .join(' | ');
    }, [records.tokenRecords, searchExpansion.yomitanErrors, t]);

    const sourceLabels = useMemo(
        () => ({
            [DictionaryTokenSource.LOCAL]: t('settings.dictionaryBrowser.sources.local'),
            [DictionaryTokenSource.ANKI_WORD]: t('settings.dictionaryBrowser.sources.ankiWord'),
            [DictionaryTokenSource.WANIKANI]: t('settings.dictionaryBrowser.sources.waniKani'),
            [DictionaryTokenSource.ANKI_SENTENCE]: t('settings.dictionaryBrowser.sources.ankiSentence'),
        }),
        [t]
    );

    const stateLabels = useMemo(
        () => ({
            [TokenState.IGNORED]: t('settings.dictionaryTokenStateIgnored'),
        }),
        [t]
    );

    const renderStatusFilterLabel = useCallback(
        (status: TokenStatus) =>
            renderFilterLabel(
                t(`settings.dictionaryTokenStatus${status}`),
                draftViewCriteria.selectedStatusFilters[status]
            ),
        [draftViewCriteria.selectedStatusFilters, t]
    );

    const renderSourceFilterLabel = useCallback(
        (source: DictionaryTokenSource) =>
            renderFilterLabel(sourceLabels[source], draftViewCriteria.selectedSourceFilters[source]),
        [draftViewCriteria.selectedSourceFilters, sourceLabels]
    );

    const renderStateFilterLabel = useCallback(
        (state: TokenState) => renderFilterLabel(stateLabels[state], draftViewCriteria.selectedStateFilters[state]),
        [draftViewCriteria.selectedStateFilters, stateLabels]
    );

    const assignmentIdsCardIdsLabel = `${t('settings.dictionaryBrowser.columns.assignmentIds')} / ${t(
        'settings.dictionaryBrowser.columns.cardIds'
    )}`;
    const subjectIdsNoteIdsLabel = `${t('settings.dictionaryBrowser.columns.subjectIds')} / ${t(
        'settings.dictionaryBrowser.columns.noteIds'
    )}`;

    const waniKaniAssignmentRecordsBySubjectByTrack = useMemo(() => {
        const recordsByTrack: Record<number, Record<number, DictionaryWaniKaniAssignmentRecordWithStatus[]>> = {};
        for (const [trackString, trackAssignmentRecords] of Object.entries(records.waniKaniAssignmentRecords ?? {})) {
            const recordTrack = Number(trackString);
            const recordsBySubject: Record<number, DictionaryWaniKaniAssignmentRecordWithStatus[]> = {};
            for (const assignmentRecord of Object.values(trackAssignmentRecords)) {
                const subjectAssignmentRecords = recordsBySubject[assignmentRecord.subjectId];
                if (subjectAssignmentRecords) {
                    subjectAssignmentRecords.push(assignmentRecord);
                } else {
                    recordsBySubject[assignmentRecord.subjectId] = [assignmentRecord];
                }
            }
            recordsByTrack[recordTrack] = recordsBySubject;
        }
        return recordsByTrack;
    }, [records.waniKaniAssignmentRecords]);

    const rows = useMemo(() => {
        return records.tokenRecords.map((record) => {
            const trackConfig =
                record.track === LOCAL_TOKEN_TRACK ? defaultDictionaryTrack : dictionaryTracks[record.track];
            const treatSuspended = trackConfig?.dictionaryAnkiTreatSuspended ?? 'NORMAL';
            const isAnkiRecord =
                record.source === DictionaryTokenSource.ANKI_WORD ||
                record.source === DictionaryTokenSource.ANKI_SENTENCE;
            const isWaniKaniRecord = record.source === DictionaryTokenSource.WANIKANI;
            const trackCardRecords = records.ankiCardRecords[record.track];
            const cardRecords = isAnkiRecord
                ? record.cardIds
                      .map((cardId) => trackCardRecords?.[cardId])
                      .filter((cardRecord): cardRecord is DictionaryAnkiCardRecord => cardRecord !== undefined)
                : [];
            const trackWaniKaniAssignmentRecordsBySubject = waniKaniAssignmentRecordsBySubjectByTrack[record.track];
            const waniKaniAssignmentRecords = isWaniKaniRecord
                ? record.cardIds.flatMap((subjectId) => trackWaniKaniAssignmentRecordsBySubject?.[subjectId] ?? [])
                : [];
            const trackWaniKaniSubjectRecords = records.waniKaniSubjectRecords?.[record.track];
            const waniKaniSubjectStatuses: TokenStatusInfo[] = waniKaniAssignmentRecords.flatMap((assignmentRecord) => {
                const subjectRecord = trackWaniKaniSubjectRecords?.[assignmentRecord.subjectId];
                if (!subjectRecord) return [];
                return [
                    {
                        waniKani: {
                            assignmentId: assignmentRecord.assignmentId,
                            availableAt: assignmentRecord.data.available_at,
                            subjectId: assignmentRecord.subjectId,
                            subjectLevel: subjectRecord.data.level,
                        },
                        status: assignmentRecord.status,
                        suspended: false,
                    },
                ];
            });
            const ankiNoteIds = dedupeNumbers(cardRecords.map((cardRecord) => cardRecord.noteId));
            const status = isAnkiRecord
                ? getTokenStatus(
                      cardRecords.map((cardRecord) => ({
                          cardId: cardRecord.cardId,
                          status: cardRecord.status,
                          suspended: cardRecord.suspended,
                      })),
                      treatSuspended
                  )
                : isWaniKaniRecord
                  ? getTokenStatus(waniKaniSubjectStatuses, 'NORMAL')
                  : record.status!;
            const suspendedValues = Array.from(new Set(cardRecords.map((cardRecord) => cardRecord.suspended)));
            let suspendedDisplay = '';
            let suspendedFilterValue: SuspendedFilter = 'all';
            let suspendedSortValue = -1;
            let suspendedColor: string | undefined;

            if (isAnkiRecord) {
                if (!suspendedValues.length || suspendedValues.every((value) => !value)) {
                    suspendedDisplay = t('settings.dictionaryBrowser.suspended.no');
                    suspendedFilterValue = 'no';
                    suspendedSortValue = 0;
                    suspendedColor = theme.palette.success.main;
                } else if (suspendedValues.every(Boolean)) {
                    suspendedDisplay = t('settings.dictionaryBrowser.suspended.yes');
                    suspendedFilterValue = 'yes';
                    suspendedSortValue = 2;
                    suspendedColor = theme.palette.warning.dark;
                } else {
                    suspendedDisplay = t('settings.dictionaryBrowser.suspended.mixed');
                    suspendedFilterValue = 'mixed';
                    suspendedSortValue = 1;
                    suspendedColor = theme.palette.warning.main;
                }
            }
            const lemmasDisplay = formatList(record.lemmas);
            const statesDisplay = formatList(record.states.map((state) => stateLabels[state]));
            const cardIds = isWaniKaniRecord
                ? dedupeNumbers(waniKaniAssignmentRecords.map((assignmentRecord) => assignmentRecord.assignmentId))
                : dedupeNumbers(record.cardIds);
            const noteIds = isWaniKaniRecord ? dedupeNumbers(record.cardIds) : ankiNoteIds;
            const hasExternalIdColumns = isAnkiRecord || isWaniKaniRecord;

            return {
                tokenKey: [record.token, record.source, record.track, record.profile],
                selectionKey: tokenKeyToString([record.token, record.source, record.track, record.profile]),
                selectable: record.source === DictionaryTokenSource.LOCAL,
                token: record.token,
                tokenSearchTerms: normalizedLookupTerms(record.token),
                lemmas: record.lemmas,
                lemmasDisplay,
                lemmaSearchTerms: Array.from(new Set(record.lemmas.flatMap((lemma) => normalizedLookupTerms(lemma)))),
                source: record.source,
                sourceDisplay: sourceLabels[record.source],
                status,
                statusColor: statusColorForTrack(trackConfig, status),
                states: record.states,
                statesDisplay,
                trackDisplay: record.source === DictionaryTokenSource.LOCAL ? '' : String(record.track + 1),
                trackSortValue: record.source === DictionaryTokenSource.LOCAL ? LOCAL_TOKEN_TRACK : record.track + 1,
                cardIds,
                cardIdsDisplay: hasExternalIdColumns ? formatList(cardIds) : '',
                noteIds,
                noteIdsDisplay: hasExternalIdColumns ? formatList(noteIds) : '',
                suspendedDisplay,
                suspendedFilterValue,
                suspendedSortValue,
                suspendedColor,
            } satisfies WordBrowserRow;
        });
    }, [
        defaultDictionaryTrack,
        dictionaryTracks,
        records,
        sourceLabels,
        statusColorForTrack,
        stateLabels,
        t,
        theme.palette.success.main,
        theme.palette.warning.dark,
        theme.palette.warning.main,
        waniKaniAssignmentRecordsBySubjectByTrack,
    ]);

    const trackFilterOptions = useMemo(() => {
        const trackValues = Array.from(new Set(rows.map((row) => row.trackSortValue))).sort((lhs, rhs) => lhs - rhs);
        return trackValues.map((trackValue) => ({
            value: trackValue,
            label:
                trackValue === LOCAL_TOKEN_TRACK
                    ? sourceLabels[DictionaryTokenSource.LOCAL]
                    : t('settings.subtitleTrackChoice', { trackNumber: trackValue }),
        }));
    }, [rows, sourceLabels, t]);

    const renderTrackFilterLabel = useCallback(
        (trackValue: number) => {
            const trackLabel =
                trackFilterOptions.find((option) => option.value === trackValue)?.label ??
                (trackValue === LOCAL_TOKEN_TRACK
                    ? sourceLabels[DictionaryTokenSource.LOCAL]
                    : t('settings.subtitleTrackChoice', { trackNumber: trackValue }));
            return renderFilterLabel(trackLabel, draftViewCriteria.selectedTrackFilters[trackValue]);
        },
        [draftViewCriteria.selectedTrackFilters, sourceLabels, t, trackFilterOptions]
    );

    const statusFilterTrackValues = useMemo(() => {
        const includedTrackFilters = trackFilterOptions
            .map((option) => option.value)
            .filter((trackValue) => draftViewCriteria.selectedTrackFilters[trackValue] === 'include');
        return includedTrackFilters.length > 0
            ? includedTrackFilters
            : trackFilterOptions.map((option) => option.value);
    }, [draftViewCriteria.selectedTrackFilters, trackFilterOptions]);

    const toggleFilterPopover = useCallback((key: FilterPopoverKey, anchorEl: HTMLElement) => {
        setOpenFilterPopover((current) =>
            current?.key === key && current.anchorEl === anchorEl
                ? undefined
                : {
                      key,
                      anchorEl,
                  }
        );
    }, []);

    const closeFilterPopover = useCallback(() => {
        setOpenFilterPopover(undefined);
    }, []);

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

    const handleSortColumnClick = useCallback(
        (field: SortField) => {
            updateDraftViewCriteria(singleSelectAutoRefreshDelayMs, (current) => {
                if (current.sortField === field) {
                    return {
                        ...current,
                        sortDirection: current.sortDirection === 'asc' ? 'desc' : 'asc',
                    };
                }
                return {
                    ...current,
                    sortField: field,
                    sortDirection: 'asc',
                };
            });
        },
        [updateDraftViewCriteria]
    );

    const renderSortableHeader = useCallback(
        (field: SortField, label: string) => (
            <TableSortLabel
                active={draftViewCriteria.sortField === field}
                direction={draftViewCriteria.sortField === field ? draftViewCriteria.sortDirection : 'asc'}
                onClick={() => handleSortColumnClick(field)}
            >
                {label}
            </TableSortLabel>
        ),
        [draftViewCriteria.sortField, draftViewCriteria.sortDirection, handleSortColumnClick]
    );

    const renderHeaderCell = useCallback(
        (field: SortField, label: string, filterKey?: FilterPopoverKey, filterActive = false) => (
            <Stack direction="row" spacing={0.5} alignItems="center" justifyContent="space-between">
                {renderSortableHeader(field, label)}
                {filterKey && (
                    <Badge color="primary" variant="dot" invisible={!filterActive}>
                        <IconButton
                            size="small"
                            color={filterActive ? 'primary' : 'default'}
                            aria-label={`${label} filter`}
                            onClick={(event) => toggleFilterPopover(filterKey, event.currentTarget)}
                        >
                            <FilterListIcon fontSize="small" />
                        </IconButton>
                    </Badge>
                )}
            </Stack>
        ),
        [renderSortableHeader, toggleFilterPopover]
    );

    const renderClearAdornment = useCallback(
        (value: string, onClear: () => void) =>
            value.length ? (
                <InputAdornment position="end">
                    <IconButton edge="end" size="small" aria-label={t('action.deleteAll')} onClick={onClear}>
                        <CloseIcon fontSize="small" />
                    </IconButton>
                </InputAdornment>
            ) : undefined,
        [t]
    );

    const handleBulkApplyUpdateToSelected = useCallback(
        async (updateInputs: DictionaryRecordUpdateInput[], applyStrategy: ApplyStrategy) => {
            setMutating(true);
            try {
                await dictionaryProvider.updateRecords(activeProfile, updateInputs, applyStrategy);
                setSelectedRowKeys(new Set());
                await loadRecords(draftViewCriteria);
            } catch (error) {
                setLoadError(error instanceof Error ? error.message : String(error));
            } finally {
                setMutating(false);
            }
        },
        [dictionaryProvider, loadRecords, draftViewCriteria, activeProfile]
    );

    const handleBulkDeleteSelected = useCallback(
        async (tokenKeys: DictionaryTokenKey[]) => {
            if (!selectedRows.length) return;
            setMutating(true);
            try {
                await dictionaryProvider.deleteRecords(activeProfile, tokenKeys);
                setSelectedRowKeys(new Set());
                await loadRecords(draftViewCriteria);
            } catch (error) {
                setLoadError(error instanceof Error ? error.message : String(error));
            } finally {
                setMutating(false);
            }
        },
        [dictionaryProvider, loadRecords, draftViewCriteria, activeProfile, selectedRows]
    );

    return (
        <>
            <Dialog
                open={open}
                onClose={mutating ? undefined : onClose}
                fullScreen={fullScreen}
                fullWidth
                maxWidth="xl"
            >
                <DialogToolbar
                    title={t('settings.dictionaryBrowser.title')}
                    onClose={onClose}
                    closeDisabled={mutating}
                />
                <DialogContent sx={{ pt: 1 }}>
                    <Stack spacing={2}>
                        {loadError && <Alert severity="error">{loadError}</Alert>}
                        {visibleYomitanError && appliedViewCriteria.searchQuery.trim().length > 0 && (
                            <Alert severity="warning">
                                {t('settings.dictionaryBrowser.yomitanWarning', { message: visibleYomitanError })}
                            </Alert>
                        )}
                        <TableContainer
                            ref={tableContainerRef}
                            component={Paper}
                            variant="outlined"
                            sx={{ maxHeight: fullScreen ? '60vh' : '55vh' }}
                        >
                            <Table stickyHeader size="small">
                                <TableHead
                                    sx={{
                                        '& .MuiTableCell-head': {
                                            borderBottom: 0,
                                            backgroundColor: theme.palette.background.paper,
                                        },
                                        '& .MuiTableRow-root:first-of-type .MuiTableCell-head': {
                                            top: 0,
                                            zIndex: 3,
                                            height: 40,
                                            boxSizing: 'border-box',
                                        },
                                    }}
                                >
                                    <TableRow
                                        sx={{
                                            boxShadow: `inset 0 -1px 0 ${theme.palette.divider}`,
                                            whiteSpace: 'nowrap',
                                        }}
                                    >
                                        <TableCell padding="checkbox">
                                            <Checkbox
                                                checked={allVisibleSelected}
                                                indeterminate={partiallyVisibleSelected}
                                                onChange={toggleSelectAllVisible}
                                                disabled={!pagedVisibleSelectableRows.length}
                                            />
                                        </TableCell>
                                        <TableCell>
                                            {renderHeaderCell(
                                                'token',
                                                t('settings.dictionaryBrowser.columns.word'),
                                                'search',
                                                draftViewCriteria.searchQuery.length > 0
                                            )}
                                        </TableCell>
                                        <TableCell>
                                            {renderSortableHeader(
                                                'lemmas',
                                                t('settings.dictionaryBrowser.columns.lemmas')
                                            )}
                                        </TableCell>
                                        <TableCell>
                                            {renderHeaderCell(
                                                'source',
                                                t('settings.dictionaryBrowser.columns.source'),
                                                'source',
                                                Object.keys(draftViewCriteria.selectedSourceFilters).length > 0
                                            )}
                                        </TableCell>
                                        <TableCell>
                                            {renderHeaderCell(
                                                'status',
                                                t('settings.dictionaryBrowser.columns.status'),
                                                'status',
                                                Object.keys(draftViewCriteria.selectedStatusFilters).length > 0
                                            )}
                                        </TableCell>
                                        <TableCell>
                                            {renderHeaderCell(
                                                'states',
                                                t('settings.dictionaryBrowser.columns.states'),
                                                'states',
                                                Object.keys(draftViewCriteria.selectedStateFilters).length > 0
                                            )}
                                        </TableCell>
                                        <TableCell>
                                            {renderHeaderCell(
                                                'track',
                                                t('settings.dictionaryBrowser.columns.track'),
                                                'track',
                                                Object.keys(draftViewCriteria.selectedTrackFilters).length > 0
                                            )}
                                        </TableCell>
                                        <TableCell>
                                            {renderHeaderCell(
                                                'cardIds',
                                                assignmentIdsCardIdsLabel,
                                                'cardIds',
                                                draftViewCriteria.cardIdFilter.length > 0
                                            )}
                                        </TableCell>
                                        <TableCell>
                                            {renderHeaderCell(
                                                'noteIds',
                                                subjectIdsNoteIdsLabel,
                                                'noteIds',
                                                draftViewCriteria.noteIdFilter.length > 0
                                            )}
                                        </TableCell>
                                        <TableCell>
                                            {renderHeaderCell(
                                                'suspended',
                                                t('settings.dictionaryBrowser.columns.suspended'),
                                                'suspended',
                                                draftViewCriteria.suspendedFilter !== 'all'
                                            )}
                                        </TableCell>
                                    </TableRow>
                                </TableHead>
                                <TableBody>
                                    {pagedVisibleRows.length === 0 && !loading && (
                                        <TableRow>
                                            <TableCell colSpan={10}>
                                                <Typography color="text.secondary">
                                                    {t('settings.dictionaryBrowser.noResults')}
                                                </Typography>
                                            </TableCell>
                                        </TableRow>
                                    )}
                                    {pagedVisibleRows.map((row) => (
                                        <WordBrowserTableRow
                                            key={row.selectionKey}
                                            row={row}
                                            selected={selectedRowKeys.has(row.selectionKey)}
                                            onSelectRow={handleSelectRow}
                                            renderStatusLabel={renderStatusLabel}
                                        />
                                    ))}
                                </TableBody>
                            </Table>
                        </TableContainer>
                        <Popover
                            open={openFilterPopover !== undefined}
                            anchorEl={openFilterPopover?.anchorEl}
                            onClose={closeFilterPopover}
                            anchorOrigin={{ vertical: 'bottom', horizontal: 'left' }}
                            transformOrigin={{ vertical: 'top', horizontal: 'left' }}
                            PaperProps={{ sx: { p: 1.5, width: 280, maxWidth: 'calc(100vw - 32px)' } }}
                        >
                            <Stack spacing={1.5}>
                                {openFilterPopover?.key === 'search' && (
                                    <>
                                        <FilterHeading>{t('settings.dictionaryBrowser.columns.word')}</FilterHeading>
                                        <TextField
                                            autoFocus
                                            placeholder={t('settings.dictionaryBrowser.searchPlaceholder')}
                                            value={draftViewCriteria.searchQuery}
                                            onChange={(event) =>
                                                updateDraftTextCriteria('searchQuery', event.target.value)
                                            }
                                            slotProps={{
                                                input: {
                                                    endAdornment: renderClearAdornment(
                                                        draftViewCriteria.searchQuery,
                                                        () => clearDraftTextCriteria('searchQuery')
                                                    ),
                                                },
                                            }}
                                            size="small"
                                            fullWidth
                                        />
                                    </>
                                )}
                                {openFilterPopover?.key === 'source' && (
                                    <>
                                        <CyclingFilterList
                                            title={t('settings.dictionaryBrowser.columns.source')}
                                            options={filterableSources}
                                            selectedFilters={draftViewCriteria.selectedSourceFilters}
                                            onToggle={(source) => cycleFilter('selectedSourceFilters', source)}
                                            renderMenuItemLabel={(source) => (
                                                <ListItemText primary={renderSourceFilterLabel(source)} />
                                            )}
                                        />
                                    </>
                                )}
                                {openFilterPopover?.key === 'status' && (
                                    <>
                                        <CyclingFilterList
                                            title={t('settings.dictionaryBrowser.columns.status')}
                                            options={filterStatusOptions}
                                            selectedFilters={draftViewCriteria.selectedStatusFilters}
                                            onToggle={(status) => cycleFilter('selectedStatusFilters', status)}
                                            renderMenuItemLabel={(status) => (
                                                <ListItemText
                                                    primary={renderStatusFilterLabel(status)}
                                                    slotProps={{
                                                        primary: {
                                                            sx: {
                                                                color: statusColorForTrackValues(
                                                                    statusFilterTrackValues,
                                                                    status
                                                                ),
                                                            },
                                                        },
                                                    }}
                                                />
                                            )}
                                        />
                                    </>
                                )}
                                {openFilterPopover?.key === 'states' && (
                                    <>
                                        <CyclingFilterList
                                            options={filterableStates}
                                            selectedFilters={draftViewCriteria.selectedStateFilters}
                                            onToggle={(state) => cycleFilter('selectedStateFilters', state)}
                                            renderMenuItemLabel={(state) => (
                                                <ListItemText primary={renderStateFilterLabel(state)} />
                                            )}
                                        />
                                    </>
                                )}
                                {openFilterPopover?.key === 'track' && (
                                    <>
                                        <CyclingFilterList
                                            title={t('settings.dictionaryBrowser.columns.track')}
                                            options={trackFilterOptions.map((option) => option.value)}
                                            selectedFilters={draftViewCriteria.selectedTrackFilters}
                                            onToggle={(trackValue) => cycleFilter('selectedTrackFilters', trackValue)}
                                            renderMenuItemLabel={(trackValue) => (
                                                <ListItemText primary={renderTrackFilterLabel(trackValue)} />
                                            )}
                                        />
                                    </>
                                )}
                                {openFilterPopover?.key === 'cardIds' && (
                                    <>
                                        <FilterHeading>{assignmentIdsCardIdsLabel}</FilterHeading>
                                        <TextField
                                            autoFocus
                                            placeholder={assignmentIdsCardIdsLabel}
                                            value={draftViewCriteria.cardIdFilter}
                                            onChange={(event) =>
                                                updateDraftTextCriteria('cardIdFilter', event.target.value)
                                            }
                                            slotProps={{
                                                input: {
                                                    endAdornment: renderClearAdornment(
                                                        draftViewCriteria.cardIdFilter,
                                                        () => clearDraftTextCriteria('cardIdFilter')
                                                    ),
                                                },
                                            }}
                                            size="small"
                                            fullWidth
                                        />
                                    </>
                                )}
                                {openFilterPopover?.key === 'noteIds' && (
                                    <>
                                        <FilterHeading>{subjectIdsNoteIdsLabel}</FilterHeading>
                                        <TextField
                                            autoFocus
                                            placeholder={subjectIdsNoteIdsLabel}
                                            value={draftViewCriteria.noteIdFilter}
                                            onChange={(event) =>
                                                updateDraftTextCriteria('noteIdFilter', event.target.value)
                                            }
                                            slotProps={{
                                                input: {
                                                    endAdornment: renderClearAdornment(
                                                        draftViewCriteria.noteIdFilter,
                                                        () => clearDraftTextCriteria('noteIdFilter')
                                                    ),
                                                },
                                            }}
                                            size="small"
                                            fullWidth
                                        />
                                    </>
                                )}
                                {openFilterPopover?.key === 'suspended' && (
                                    <>
                                        <FilterHeading>
                                            {t('settings.dictionaryBrowser.columns.suspended')}
                                        </FilterHeading>
                                        <RadioGroup
                                            value={draftViewCriteria.suspendedFilter}
                                            onChange={(event) =>
                                                updateDraftViewCriteria(singleSelectAutoRefreshDelayMs, (current) => ({
                                                    ...current,
                                                    suspendedFilter: event.target.value as SuspendedFilter,
                                                }))
                                            }
                                            sx={{ pl: 1, pr: 1 }}
                                        >
                                            <FormControlLabel
                                                value="all"
                                                control={<Radio size="small" />}
                                                label={t('settings.dictionaryBrowser.suspended.all')}
                                            />
                                            <FormControlLabel
                                                value="yes"
                                                control={<Radio size="small" />}
                                                label={t('settings.dictionaryBrowser.suspended.yes')}
                                            />
                                            <FormControlLabel
                                                value="no"
                                                control={<Radio size="small" />}
                                                label={t('settings.dictionaryBrowser.suspended.no')}
                                            />
                                            <FormControlLabel
                                                value="mixed"
                                                control={<Radio size="small" />}
                                                label={t('settings.dictionaryBrowser.suspended.mixed')}
                                            />
                                        </RadioGroup>
                                    </>
                                )}
                            </Stack>
                        </Popover>
                        <div style={{ display: 'flex', alignItems: 'flex-start' }}>
                            <Typography variant="body2" color="text.secondary" sx={{ flexGrow: 1 }}>
                                {t('settings.dictionaryBrowser.results', {
                                    shown: visibleRows.length,
                                    total: rows.length,
                                })}
                            </Typography>
                            <PageSelector
                                pageSize={pageSize}
                                pageCount={pageCount}
                                clampedCurrentPage={clampedCurrentPage}
                                totalRows={visibleRows.length}
                                goToPage={goToPage}
                                onPageSize={setPageSize}
                                onCurrentPage={setCurrentPage}
                            />
                        </div>
                    </Stack>
                </DialogContent>
                <DialogActions>
                    {selectedCount > 0 && (
                        <Button onClick={() => setBulkUpdateDialogOpen(true)} loading={loading}>
                            {t('settings.dictionaryBrowser.updateSelected', { selectedCount })}
                        </Button>
                    )}
                    <Button
                        startIcon={<RefreshIcon />}
                        onClick={() => void loadRecords(draftViewCriteria)}
                        loading={loading}
                        disabled={mutating}
                    >
                        {t('action.reload')}
                    </Button>
                    <Button onClick={onClose} disabled={mutating}>
                        {t('action.close')}
                    </Button>
                </DialogActions>
            </Dialog>
            <BulkUpdateDialog
                open={bulkUpdateDialogOpen}
                onClose={() => setBulkUpdateDialogOpen(false)}
                selectedRows={selectedRows}
                statusColorForTrackValues={statusColorForTrackValues}
                onApplyToSelected={handleBulkApplyUpdateToSelected}
                onDeleteSelected={handleBulkDeleteSelected}
            />
        </>
    );
}
