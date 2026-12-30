import InputAdornment from '@mui/material/InputAdornment';
import type { TextFieldProps } from '@mui/material/TextField';
import SettingsTextField from './SettingsTextField';

type Props = Pick<TextFieldProps, 'label' | 'helperText' | 'placeholder' | 'size' | 'fullWidth'> & {
    min?: number;
    max?: number;
    step: number;
    'aria-label'?: string;
    unit?: string;
} & (
        | { value: number; onChange: (value: number) => void; onInput?: never }
        | { value: string; onInput: (text: string) => void; onBlur: () => void; onChange?: never }
    );

export default function SettingsNumberField({
    min,
    max,
    step,
    unit,
    'aria-label': ariaLabel,
    onChange,
    onInput,
    ...field
}: Props) {
    return (
        <SettingsTextField
            {...field}
            type="number"
            color="primary"
            onChange={({ target }) => (onInput ? onInput(target.value) : onChange(Number(target.value)))}
            slotProps={{
                htmlInput: { min, max, step, 'aria-label': ariaLabel },
                input: unit ? { endAdornment: <InputAdornment position="end">{unit}</InputAdornment> } : undefined,
            }}
        />
    );
}
