import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import IconButton from '@mui/material/IconButton';
import LinearProgress from '@mui/material/LinearProgress';
import Typography, { type TypographyProps } from '@mui/material/Typography';
import InfoOutlinedIcon from '@mui/icons-material/InfoOutlined';
import Tooltip from '@mui/material/Tooltip';
import { SxProps, type Theme } from '@mui/material/styles';
import BarChartIcon from '@mui/icons-material/BarChart';

export function StatisticsInfoTooltip({ label, lines }: { label: string; lines: string[] }) {
    return (
        <Tooltip
            placement="top"
            title={
                <Box sx={{ display: 'flex', flexDirection: 'column', gap: 0.5 }}>
                    {lines.map((line) => (
                        <Typography key={line} variant="caption" sx={{ color: 'inherit', lineHeight: 1.4 }}>
                            {line}
                        </Typography>
                    ))}
                </Box>
            }
        >
            <IconButton aria-label={label} size="small" sx={{ p: 0.25, color: 'text.secondary' }}>
                <InfoOutlinedIcon sx={{ fontSize: 24 }} />
            </IconButton>
        </Tooltip>
    );
}

export function StatisticsSectionHeading({ title, infoLines }: { title: string; infoLines?: string[] }) {
    return (
        <Box sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.5 }}>
            <Typography variant="h6">{title}</Typography>
            {infoLines !== undefined && <StatisticsInfoTooltip label={title} lines={infoLines} />}
        </Box>
    );
}

export function StatisticsSectionSubHeading({
    children,
    marginBottom = 1,
}: {
    children: React.ReactNode;
    marginBottom?: number;
}) {
    return (
        <Typography variant="body1" sx={{ mb: marginBottom, fontWeight: 500 }}>
            {children}
        </Typography>
    );
}

interface SentenceStatProps {
    label: string;
    value: string | number;
    typographyVariant?: TypographyProps['variant'];
    sx?: SxProps<Theme>;
    valueSx?: SxProps<Theme>;
}

export function StatRow({ label: fieldName, value, sx, typographyVariant, valueSx }: SentenceStatProps) {
    return (
        <Box sx={{ display: 'flex', justifyContent: 'space-between', ...(sx ?? {}) }}>
            <Typography variant={typographyVariant ?? 'body2'}>{fieldName}</Typography>
            <Typography variant={typographyVariant ?? 'body2'} sx={valueSx}>
                {value}
            </Typography>
        </Box>
    );
}

interface Stat {
    label: string;
    value: string | number;
}

interface StatBoxesProps {
    keyPrefix: string;
    stats: Stat[];
}

export function StatBoxes({ keyPrefix, stats }: StatBoxesProps) {
    return (
        <Box
            sx={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))',
                gap: 1,
            }}
        >
            {stats.map(({ label, value }) => (
                <Box
                    key={`${keyPrefix}-${label}`}
                    sx={{
                        p: 1,
                        borderRadius: 1,
                        border: '1px solid',
                        borderColor: 'divider',
                    }}
                >
                    <Typography variant="caption" color="text.secondary">
                        {label}
                    </Typography>
                    <Typography variant="subtitle1">{value}</Typography>
                </Box>
            ))}
        </Box>
    );
}

export function StatisticsSelector<T extends string | number>({
    selected,
    onSelect,
    options,
}: {
    selected: T;
    onSelect: (value: T) => void;
    options: { value: T; label: string }[];
}) {
    return (
        <Box sx={{ display: 'flex', gap: 2, alignItems: 'center', flexWrap: 'wrap' }}>
            {options.map(({ value, label }) => (
                <div key={value}>
                    <Button
                        aria-pressed={selected === value}
                        variant={selected === value ? 'contained' : 'outlined'}
                        startIcon={<BarChartIcon />}
                        onClick={() => onSelect(value)}
                        size="small"
                    >
                        {label}
                    </Button>
                </div>
            ))}
        </Box>
    );
}

export function StatisticsProgress({
    label,
    value,
    indeterminate = false,
}: {
    label: string;
    value: number;
    indeterminate?: boolean;
}) {
    return (
        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 0.75 }}>
            <Typography variant="caption" color="text.secondary">
                {label}
            </Typography>
            <LinearProgress
                variant={indeterminate ? 'indeterminate' : 'determinate'}
                value={value}
                sx={{ height: 6, borderRadius: 999 }}
            />
        </Box>
    );
}
