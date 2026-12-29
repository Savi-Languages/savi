import React from 'react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import Alert from '@mui/material/Alert';
import Button from '@mui/material/Button';
import Checkbox from '@mui/material/Checkbox';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import MenuItem from '@mui/material/MenuItem';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import FormControlLabel from '@mui/material/FormControlLabel';
import { DictionaryTokenKey, LOCAL_TOKEN_TRACK, DictionaryRecordUpdateInput } from '@/lib/dictionary-db';
import { ApplyStrategy, TokenState, TokenStatus } from '@/lib/settings';
import Box from '@mui/material/Box';
import DialogToolbar from '../DialogToolbar';
import {
    type WordBrowserRow,
    type FilterMode,
    filterableTokenStatuses,
    nextFilterMode,
    renderFilterLabel,
} from './criteria';

export const BulkUpdateDialog: React.FC<{
    open: boolean;
    selectedRows: WordBrowserRow[];
    statusColorForTrackValues: (trackValues: number[], status: TokenStatus) => string | undefined;
    onApplyToSelected: (rows: DictionaryRecordUpdateInput[], applyStrategy: ApplyStrategy) => Promise<void>;
    onDeleteSelected: (keys: DictionaryTokenKey[]) => Promise<void>;
    onClose: () => void;
}> = ({ open, selectedRows, statusColorForTrackValues, onApplyToSelected, onDeleteSelected, onClose }) => {
    const { t } = useTranslation();
    const stateLabels = useMemo(
        () => ({
            [TokenState.IGNORED]: t('settings.dictionaryTokenStateIgnored'),
        }),
        [t]
    );
    const [mutating, setMutating] = useState<boolean>(false);
    const [bulkStatus, setBulkStatus] = useState<TokenStatus | ''>('');
    const [bulkIgnoredState, setBulkIgnoredState] = useState<FilterMode>();
    const [bulkStates, setBulkStates] = useState<TokenState[]>([]);
    const [bulkStatesApplyStrategy, setBulkStatesApplyStrategy] = useState<ApplyStrategy>(ApplyStrategy.REPLACE);
    const [confirmApplyOpen, setConfirmApplyOpen] = useState(false);
    const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
    const [error, setError] = useState<string>();

    const filterStatusOptions = useMemo(() => filterableTokenStatuses(), []);
    const bulkStatusTrackValues = useMemo(
        () =>
            selectedRows.length > 0
                ? Array.from(new Set(selectedRows.map((row) => row.trackSortValue)))
                : [LOCAL_TOKEN_TRACK],
        [selectedRows]
    );

    const bulkStatesConfigured = bulkIgnoredState !== undefined || bulkStates.length > 0;
    const canApplyToSelected = selectedRows.length > 0 && (bulkStatus !== '' || bulkStatesConfigured) && !mutating;

    const cycleBulkIgnoredState = useCallback(() => {
        const nextState = nextFilterMode(bulkIgnoredState);
        setBulkIgnoredState(nextState);
        setBulkStates(nextState === 'include' ? [TokenState.IGNORED] : []);
        setBulkStatesApplyStrategy(ApplyStrategy.REPLACE);
    }, [bulkIgnoredState]);

    useEffect(() => {
        setBulkStatus('');
        setError(undefined);
        setBulkIgnoredState(undefined);
        setBulkStates([]);
        setBulkStatesApplyStrategy(ApplyStrategy.REPLACE);
        setConfirmApplyOpen(false);
        setConfirmDeleteOpen(false);
    }, [open]);

    const handleApplyToSelected = useCallback(async () => {
        if (!selectedRows.length) return;
        setConfirmApplyOpen(false);
        setMutating(true);
        try {
            await onApplyToSelected(
                selectedRows.map((row) => ({
                    tokenKey: row.tokenKey,
                    status: bulkStatus === '' ? row.status : bulkStatus,
                    states: bulkStatesConfigured ? bulkStates : row.states,
                })),
                bulkStatesConfigured ? bulkStatesApplyStrategy : ApplyStrategy.REPLACE // Keep existing states if not modifying
            );
            onClose();
        } catch (error) {
            setError(error instanceof Error ? error.message : String(error));
        } finally {
            setMutating(false);
        }
    }, [
        bulkStatesConfigured,
        bulkStates,
        bulkStatesApplyStrategy,
        bulkStatus,
        selectedRows,
        onApplyToSelected,
        onClose,
    ]);

    const handleDeleteSelected = useCallback(async () => {
        if (!selectedRows.length) return;
        setConfirmDeleteOpen(false);
        setMutating(true);
        try {
            await onDeleteSelected(selectedRows.map((row) => row.tokenKey));
            onClose();
        } catch (error) {
            setError(error instanceof Error ? error.message : String(error));
        } finally {
            setMutating(false);
        }
    }, [selectedRows, onDeleteSelected, onClose]);

    return (
        <>
            <Dialog open={open} onClose={onClose}>
                <DialogToolbar
                    title={t('settings.dictionaryBrowser.updateSelected', { selectedCount: selectedRows.length })}
                    onClose={onClose}
                    closeDisabled={mutating}
                    noWrap
                />
                <DialogContent>
                    <Box display="flex" flexDirection="column" sx={{ gap: 1 }}>
                        {error && <Alert severity="error">{error}</Alert>}
                        <TextField
                            select
                            fullWidth
                            size="small"
                            sx={{ flexGrow: 1, mr: 1 }}
                            value={bulkStatus}
                            label={t('settings.dictionaryBrowser.bulkStatus')}
                            onChange={(event) =>
                                setBulkStatus(
                                    event.target.value === '' ? '' : (Number(event.target.value) as TokenStatus)
                                )
                            }
                        >
                            <MenuItem value="">
                                <Typography color="text.secondary">
                                    {t('settings.dictionaryBrowser.bulkStatus')}
                                </Typography>
                            </MenuItem>
                            {filterStatusOptions.map((tokenStatus) => (
                                <MenuItem key={tokenStatus} value={tokenStatus}>
                                    <Typography
                                        sx={{
                                            color: statusColorForTrackValues(bulkStatusTrackValues, tokenStatus),
                                            fontWeight: 500,
                                        }}
                                    >
                                        {t(`settings.dictionaryTokenStatus${tokenStatus}`)}
                                    </Typography>
                                </MenuItem>
                            ))}
                        </TextField>
                        <FormControlLabel
                            sx={{ flexWrap: 'nowrap' }}
                            control={
                                <Checkbox
                                    checked={bulkIgnoredState === 'include'}
                                    indeterminate={bulkIgnoredState === 'exclude'}
                                    onClick={cycleBulkIgnoredState}
                                />
                            }
                            label={renderFilterLabel(stateLabels[TokenState.IGNORED], bulkIgnoredState)}
                            slotProps={{ typography: { noWrap: true } }}
                        />
                    </Box>
                </DialogContent>

                <DialogActions>
                    <Button
                        color="error"
                        variant="outlined"
                        onClick={() => setConfirmDeleteOpen(true)}
                        disabled={!selectedRows.length || mutating}
                    >
                        {t('settings.dictionaryBrowser.deleteSelected')}
                    </Button>
                    <Button
                        variant="contained"
                        onClick={() => setConfirmApplyOpen(true)}
                        disabled={!canApplyToSelected}
                        loading={mutating}
                    >
                        {t('settings.dictionaryBrowser.applyToSelected')}
                    </Button>
                </DialogActions>
            </Dialog>
            <Dialog open={confirmApplyOpen} onClose={() => setConfirmApplyOpen(false)}>
                <DialogContent>
                    <Typography>
                        {t('settings.dictionaryBrowser.confirmApplyToSelected', {
                            count: selectedRows.length,
                        })}
                    </Typography>
                    {(bulkStatus === TokenStatus.UNCOLLECTED || bulkIgnoredState === 'exclude') && (
                        <Alert severity="warning" sx={{ mt: 2 }}>
                            {t('settings.dictionaryBrowser.confirmApplyToSelectedDeleteWarning')}
                        </Alert>
                    )}
                </DialogContent>
                <DialogActions>
                    <Button onClick={() => setConfirmApplyOpen(false)}>{t('action.cancel')}</Button>
                    <Button onClick={() => void handleApplyToSelected()}>
                        {t('settings.dictionaryBrowser.applyToSelected')}
                    </Button>
                </DialogActions>
            </Dialog>

            <Dialog open={confirmDeleteOpen} onClose={() => setConfirmDeleteOpen(false)}>
                <DialogContent>
                    <Typography>
                        {t('settings.dictionaryBrowser.confirmDeleteSelected', {
                            count: selectedRows.length,
                        })}
                    </Typography>
                </DialogContent>
                <DialogActions>
                    <Button onClick={() => setConfirmDeleteOpen(false)}>{t('action.cancel')}</Button>
                    <Button color="error" onClick={() => void handleDeleteSelected()}>
                        {t('action.delete')}
                    </Button>
                </DialogActions>
            </Dialog>
        </>
    );
};
