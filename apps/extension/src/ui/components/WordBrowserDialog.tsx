import Alert from '@mui/material/Alert';
import Button from '@mui/material/Button';
import Checkbox from '@mui/material/Checkbox';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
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
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import FormControlLabel from '@mui/material/FormControlLabel';
import RefreshIcon from '@mui/icons-material/Refresh';
import DialogToolbar from './DialogToolbar';
import { type Props, singleSelectAutoRefreshDelayMs, type SuspendedFilter } from './word-browser/criteria';
import { WordBrowserTableRow, FilterHeading, CyclingFilterList, PageSelector } from './word-browser/TableControls';
import { BulkUpdateDialog } from './word-browser/BulkUpdateDialog';
import { useWordSearch } from './word-browser/useWordSearch';
import { useDictionaryRows } from './word-browser/useDictionaryRows';
import { useWordSelection } from './word-browser/useWordSelection';
import { useWordActions } from './word-browser/useWordActions';

export default function WordBrowserDialog(props: Props) {
    const { open, onClose } = props;
    const wordSearch = useWordSearch(props);
    const {
        mutating,
        fullScreen,
        t,
        loadError,
        appliedViewCriteria,
        tableContainerRef,
        theme,
        draftViewCriteria,
        loading,
        selectedRowKeys,
        renderStatusLabel,
        openFilterPopover,
        updateDraftTextCriteria,
        clearDraftTextCriteria,
        filterableSources,
        cycleFilter,
        filterStatusOptions,
        statusColorForTrackValues,
        filterableStates,
        updateDraftViewCriteria,
        pageSize,
        setPageSize,
        setCurrentPage,
        setBulkUpdateDialogOpen,
        loadRecords,
        bulkUpdateDialogOpen,
    } = wordSearch;
    const dictionaryRows = useDictionaryRows(props, wordSearch);
    const {
        visibleYomitanError,
        assignmentIdsCardIdsLabel,
        subjectIdsNoteIdsLabel,
        closeFilterPopover,
        renderSourceFilterLabel,
        renderStatusFilterLabel,
        statusFilterTrackValues,
        renderStateFilterLabel,
        trackFilterOptions,
        renderTrackFilterLabel,
        rows,
    } = dictionaryRows;
    const wordSelection = useWordSelection(wordSearch, dictionaryRows);
    const {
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
        selectedRows,
    } = wordSelection;
    const wordActions = useWordActions(props, wordSearch, dictionaryRows, wordSelection);
    const {
        renderHeaderCell,
        renderSortableHeader,
        renderClearAdornment,
        handleBulkApplyUpdateToSelected,
        handleBulkDeleteSelected,
    } = wordActions;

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
