import AddIcon from '@mui/icons-material/Add';
import IconButton from '@mui/material/IconButton';
import InputAdornment from '@mui/material/InputAdornment';

interface AddItemAdornmentProps {
    disabled: boolean;
    onClick: () => void;
}

export default function AddItemAdornment({ disabled, onClick }: AddItemAdornmentProps) {
    return (
        <InputAdornment position="end">
            <IconButton disabled={disabled} onClick={onClick}>
                <AddIcon fontSize="small" />
            </IconButton>
        </InputAdornment>
    );
}
