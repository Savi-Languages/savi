import InputAdornment from '@mui/material/InputAdornment';
import IconButton from '@mui/material/IconButton';
import RefreshIcon from '@mui/icons-material/Refresh';

export default function SettingsConnectionRefresh({ onRefresh }: { onRefresh: () => void }) {
    return (
        <InputAdornment position="end">
            <IconButton onClick={onRefresh}>
                <RefreshIcon />
            </IconButton>
        </InputAdornment>
    );
}
