import { type ReactNode } from 'react';
import IconButton from '@mui/material/IconButton';
import InputAdornment from '@mui/material/InputAdornment';
import VisibilityIcon from '@mui/icons-material/Visibility';
import VisibilityOffIcon from '@mui/icons-material/VisibilityOff';
import SettingsTextField from './SettingsTextField';

interface Props {
    label: string;
    value: string;
    revealed: boolean;
    toggle: () => void;
    onChange: (value: string) => void;
    error?: boolean;
    helperText?: ReactNode;
    children?: ReactNode;
}

export default function SettingsTokenField({
    label,
    value,
    revealed,
    toggle,
    onChange,
    error,
    helperText,
    children,
}: Props) {
    const visible = revealed || !value;
    return (
        <SettingsTextField
            label={label}
            value={visible ? value : '•'.repeat(Array.from(value).length)}
            error={error}
            helperText={helperText}
            type="text"
            color="primary"
            onChange={(event) => onChange(event.target.value)}
            sx={{ '& input': { fontFamily: 'monospace' } }}
            slotProps={{
                input: {
                    disabled: !visible,
                    endAdornment: (
                        <InputAdornment position="end">
                            <IconButton
                                aria-label={label}
                                aria-pressed={visible}
                                onClick={toggle}
                                onMouseDown={(event) => event.preventDefault()}
                            >
                                {visible ? <VisibilityOffIcon /> : <VisibilityIcon />}
                            </IconButton>
                            {children}
                        </InputAdornment>
                    ),
                },
            }}
        />
    );
}
