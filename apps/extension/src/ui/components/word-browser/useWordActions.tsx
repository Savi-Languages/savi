import { useCallback } from 'react';
import Badge from '@mui/material/Badge';
import IconButton from '@mui/material/IconButton';
import InputAdornment from '@mui/material/InputAdornment';
import Stack from '@mui/material/Stack';
import TableSortLabel from '@mui/material/TableSortLabel';
import CloseIcon from '@mui/icons-material/Close';
import FilterListIcon from '@mui/icons-material/FilterList';
import { DictionaryTokenKey, DictionaryRecordUpdateInput } from '@/lib/dictionary-db';
import { ApplyStrategy } from '@/lib/settings';
import { type Props, type FilterPopoverKey, singleSelectAutoRefreshDelayMs, type SortField } from './criteria';
import { useWordSearch } from './useWordSearch';
import { useDictionaryRows } from './useDictionaryRows';
import { useWordSelection } from './useWordSelection';

export function useWordActions(
    { dictionaryProvider, activeProfile }: Props,
    {
        updateDraftViewCriteria,
        draftViewCriteria,
        t,
        setMutating,
        setSelectedRowKeys,
        loadRecords,
        setLoadError,
    }: ReturnType<typeof useWordSearch>,
    { toggleFilterPopover }: ReturnType<typeof useDictionaryRows>,
    { selectedRows }: ReturnType<typeof useWordSelection>
) {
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
    return {
        renderHeaderCell,
        renderSortableHeader,
        renderClearAdornment,
        handleBulkApplyUpdateToSelected,
        handleBulkDeleteSelected,
    };
}
