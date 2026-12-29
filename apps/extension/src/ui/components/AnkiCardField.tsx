import TextField from '@mui/material/TextField';
import type { FilledTextFieldProps } from '@mui/material/TextField';

type Props = Omit<FilledTextFieldProps, 'variant' | 'color' | 'fullWidth'>;

export default function AnkiCardField({ multiline, maxRows, ...props }: Props) {
    return (
        <TextField
            variant="filled"
            color="primary"
            fullWidth
            multiline={multiline}
            maxRows={maxRows ?? (multiline ? 8 : undefined)}
            {...props}
        />
    );
}
