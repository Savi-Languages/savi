import React from 'react';
import { memo, MouseEvent as ReactMouseEvent, useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import Checkbox from '@mui/material/Checkbox';
import IconButton from '@mui/material/IconButton';
import MenuItem from '@mui/material/MenuItem';
import Select from '@mui/material/Select';
import Stack from '@mui/material/Stack';
import TableCell from '@mui/material/TableCell';
import TableRow from '@mui/material/TableRow';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import FirstPageIcon from '@mui/icons-material/FirstPage';
import LastPageIcon from '@mui/icons-material/LastPage';
import NavigateBeforeIcon from '@mui/icons-material/NavigateBefore';
import NavigateNextIcon from '@mui/icons-material/NavigateNext';
import {
    type WordBrowserTableRowProps,
    type FilterModeValue,
    type CyclingFilterListProps,
    allPageSize,
    pageSizeOptions,
} from './criteria';

export const WordBrowserTableRow = memo(function WordBrowserTableRow({
    row,
    selected,
    onSelectRow,
    renderStatusLabel,
}: WordBrowserTableRowProps) {
    const handleSelect = useCallback(
        (event: ReactMouseEvent) => {
            if (!row.selectable) return;
            onSelectRow(row.selectionKey, {
                shiftKey: event.shiftKey,
            });
        },
        [onSelectRow, row.selectable, row.selectionKey]
    );

    return (
        <TableRow
            hover
            selected={selected}
            onMouseDown={(event) => {
                if (event.shiftKey) event.preventDefault();
            }}
            onClick={handleSelect}
            sx={row.selectable ? { cursor: 'pointer' } : undefined}
        >
            <TableCell padding="checkbox">
                {row.selectable && (
                    <Checkbox
                        size="small"
                        checked={selected}
                        onClick={(event) => {
                            event.stopPropagation();
                            handleSelect(event);
                        }}
                        onChange={() => undefined}
                    />
                )}
            </TableCell>
            <TableCell>{row.token}</TableCell>
            <TableCell>{row.lemmasDisplay}</TableCell>
            <TableCell>{row.sourceDisplay}</TableCell>
            <TableCell>{renderStatusLabel(row.status, row.statusColor)}</TableCell>
            <TableCell>{row.statesDisplay}</TableCell>
            <TableCell>{row.trackDisplay}</TableCell>
            <TableCell>{row.cardIdsDisplay}</TableCell>
            <TableCell>{row.noteIdsDisplay}</TableCell>
            <TableCell>
                <Typography sx={{ color: row.suspendedColor }}>{row.suspendedDisplay}</Typography>
            </TableCell>
        </TableRow>
    );
});

export const FilterHeading: React.FC<{ children: React.ReactNode }> = ({ children }) => (
    <Typography variant="body2" fontWeight={500} sx={{ p: 0.5 }}>
        {children}
    </Typography>
);

export function CyclingFilterList<T extends FilterModeValue>({
    title,
    options,
    selectedFilters,
    onToggle,
    renderMenuItemLabel,
}: CyclingFilterListProps<T>) {
    return (
        <Stack spacing={0.5}>
            {title !== undefined && <FilterHeading>{title}</FilterHeading>}
            {options.map((value) => (
                <MenuItem
                    key={String(value)}
                    value={value}
                    onClick={() => onToggle(value)}
                    sx={{ borderRadius: 1, p: 0 }}
                >
                    <Checkbox
                        checked={selectedFilters[value] === 'include'}
                        indeterminate={selectedFilters[value] === 'exclude'}
                    />
                    {renderMenuItemLabel(value)}
                </MenuItem>
            ))}
        </Stack>
    );
}

export const PageSelector: React.FC<{
    pageSize: number;
    pageCount: number;
    clampedCurrentPage: number;
    totalRows: number;
    goToPage: (page: number) => void;
    onPageSize: (pageSize: number) => void;
    onCurrentPage: (currentPage: number) => void;
}> = ({ pageCount, pageSize, clampedCurrentPage, totalRows, goToPage, onPageSize, onCurrentPage }) => {
    const { t } = useTranslation();
    const [pageInput, setPageInput] = useState<string>('1');

    const commitPageInput = useCallback(() => {
        const parsedPage = Number.parseInt(pageInput, 10);
        if (Number.isNaN(parsedPage)) {
            setPageInput(String(clampedCurrentPage + 1));
            return;
        }

        goToPage(parsedPage - 1);
    }, [clampedCurrentPage, goToPage, pageInput]);

    const handlePageSizeChange = useCallback(
        (nextPageSize: number) => {
            const currentOffset = pageSize === allPageSize ? 0 : clampedCurrentPage * pageSize;
            const adjustedOffset =
                nextPageSize !== allPageSize &&
                pageSize !== allPageSize &&
                nextPageSize > pageSize &&
                currentOffset > 0 &&
                currentOffset % nextPageSize === 0
                    ? currentOffset - 1
                    : currentOffset;
            const nextPage = nextPageSize === allPageSize ? 0 : Math.floor(adjustedOffset / nextPageSize);

            onPageSize(nextPageSize);
            onCurrentPage(nextPage);
            setPageInput(String(nextPage + 1));
        },
        [clampedCurrentPage, pageSize, onPageSize, onCurrentPage]
    );

    useEffect(() => {
        setPageInput(String(clampedCurrentPage + 1));
    }, [clampedCurrentPage]);

    return (
        <Stack direction="row" spacing={1} alignItems="center" flexWrap="nowrap" useFlexGap sx={{ mr: 'auto' }}>
            <IconButton
                size="small"
                onClick={() => goToPage(0)}
                disabled={clampedCurrentPage === 0 || totalRows === 0}
                aria-label="First page"
            >
                <FirstPageIcon fontSize="small" />
            </IconButton>
            <IconButton
                size="small"
                onClick={() => goToPage(clampedCurrentPage - 1)}
                disabled={clampedCurrentPage === 0 || totalRows === 0}
                aria-label="Previous page"
            >
                <NavigateBeforeIcon fontSize="small" />
            </IconButton>
            <Stack direction="row" spacing={0.75} alignItems="center">
                <TextField
                    size="small"
                    value={pageInput}
                    onChange={(event) => {
                        const nextValue = event.target.value.replace(/\D+/g, '');
                        setPageInput(nextValue);
                    }}
                    onBlur={commitPageInput}
                    onKeyDown={(event) => {
                        if (event.key === 'Enter') {
                            event.preventDefault();
                            commitPageInput();
                        }
                    }}
                    slotProps={{
                        htmlInput: {
                            inputMode: 'numeric',
                            pattern: '[0-9]*',
                            min: 1,
                            max: pageCount,
                            'aria-label': 'Page number',
                        },
                    }}
                    sx={{
                        width: 48,
                        '& input': { pt: 0.5, pb: 0.5, pl: 0.75 },
                        '& .MuiInputBase-root': { fontSize: (theme) => theme.typography.body2.fontSize },
                    }}
                    disabled={totalRows === 0}
                />
                <Typography noWrap variant="body2" color="text.secondary">
                    / {pageCount}
                </Typography>
            </Stack>
            <IconButton
                size="small"
                onClick={() => goToPage(clampedCurrentPage + 1)}
                disabled={clampedCurrentPage >= pageCount - 1 || totalRows === 0}
                aria-label="Next page"
            >
                <NavigateNextIcon fontSize="small" />
            </IconButton>
            <IconButton
                size="small"
                onClick={() => goToPage(pageCount - 1)}
                disabled={clampedCurrentPage >= pageCount - 1 || totalRows === 0}
                aria-label="Last page"
            >
                <LastPageIcon fontSize="small" />
            </IconButton>
            <Select
                size="small"
                value={pageSize}
                onChange={(event) => handlePageSizeChange(Number(event.target.value))}
                renderValue={(value) =>
                    Number(value) === allPageSize ? t('settings.dictionaryBrowser.suspended.all') : String(value)
                }
                sx={{
                    minWidth: 72,
                    '& .MuiInputBase-input': {
                        fontSize: (theme) => theme.typography.body2.fontSize,
                        pt: 0.5,
                        pb: 0.5,
                        pl: 1,
                    },
                }}
            >
                {pageSizeOptions.map((option) => (
                    <MenuItem key={option} value={option}>
                        {option === allPageSize ? t('settings.dictionaryBrowser.suspended.all') : option}
                    </MenuItem>
                ))}
            </Select>
        </Stack>
    );
};
