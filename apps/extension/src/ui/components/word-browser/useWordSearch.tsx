import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import Typography from '@mui/material/Typography';
import useMediaQuery from '@mui/material/useMediaQuery';
import { useTheme } from '@mui/material/styles';
import { DictionaryRecordsResult, LOCAL_TOKEN_TRACK } from '@/lib/dictionary-db';
import { DictionaryTrack, TokenStatus } from '@/lib/settings';
import { normalizedLookupTerms } from '@/lib/util';
import { Yomitan } from '@/lib/yomitan';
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
} from './criteria';

export function useWordSearch({
    open,
    dictionaryProvider,
    activeProfile,
    dictionaryTracks,
    supportsDictionaryWaniKani,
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
    return {
        records,
        searchExpansion,
        t,
        draftViewCriteria,
        defaultDictionaryTrack,
        theme,
        statusColorForTrack,
        setOpenFilterPopover,
        appliedViewCriteria,
        filterableSources,
        filterStatusOptions,
        filterableStates,
        setSelectedRowKeys,
        pageSize,
        currentPage,
        setCurrentPage,
        tableContainerRef,
        selectedRowKeys,
        selectionAnchorKeyRef,
        updateDraftViewCriteria,
        setMutating,
        loadRecords,
        setLoadError,
        mutating,
        fullScreen,
        loadError,
        loading,
        renderStatusLabel,
        openFilterPopover,
        updateDraftTextCriteria,
        clearDraftTextCriteria,
        cycleFilter,
        statusColorForTrackValues,
        setPageSize,
        setBulkUpdateDialogOpen,
        bulkUpdateDialogOpen,
    };
}
