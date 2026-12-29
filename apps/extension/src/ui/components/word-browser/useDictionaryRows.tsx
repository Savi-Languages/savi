import { useCallback, useMemo } from 'react';
import {
    DictionaryAnkiCardRecord,
    DictionaryWaniKaniAssignmentRecordWithStatus,
    LOCAL_TOKEN_TRACK,
    TokenStatusInfo,
} from '@/lib/dictionary-db';
import { DictionaryTokenSource, TokenState, TokenStatus } from '@/lib/settings';
import { getTokenStatus, normalizedLookupTerms } from '@/lib/util';
import {
    type Props,
    type FilterPopoverKey,
    dedupedTrackErrors,
    renderFilterLabel,
    dedupeNumbers,
    type SuspendedFilter,
    formatList,
    tokenKeyToString,
    type WordBrowserRow,
} from './criteria';
import { useWordSearch } from './useWordSearch';

export function useDictionaryRows(
    { dictionaryTracks }: Props,
    {
        records,
        searchExpansion,
        t,
        draftViewCriteria,
        defaultDictionaryTrack,
        theme,
        statusColorForTrack,
        setOpenFilterPopover,
    }: ReturnType<typeof useWordSearch>
) {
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
    return {
        trackFilterOptions,
        rows,
        toggleFilterPopover,
        visibleYomitanError,
        assignmentIdsCardIdsLabel,
        subjectIdsNoteIdsLabel,
        closeFilterPopover,
        renderSourceFilterLabel,
        renderStatusFilterLabel,
        statusFilterTrackValues,
        renderStateFilterLabel,
        renderTrackFilterLabel,
    };
}
