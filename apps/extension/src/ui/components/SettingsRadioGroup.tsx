import FormControl from '@mui/material/FormControl';
import FormLabel from '@mui/material/FormLabel';
import Radio from '@mui/material/Radio';
import RadioGroup from '@mui/material/RadioGroup';
import type { ReactNode } from 'react';
import LabelWithHoverEffect from './LabelWithHoverEffect';

type Props<Value> = {
    label: ReactNode;
    labelComponent?: 'label' | 'legend';
    row?: boolean;
    value: Value;
    options: { value: Value; label: ReactNode }[];
    onChange: (value: Value) => void;
};

export default function SettingsRadioGroup<Value extends string | number>({
    label,
    labelComponent = 'label',
    row,
    value,
    options,
    onChange,
}: Props<Value>) {
    return (
        <FormControl>
            <FormLabel component={labelComponent}>{label}</FormLabel>
            <RadioGroup row={row}>
                {options.map((option) => (
                    <LabelWithHoverEffect
                        key={option.value}
                        label={option.label}
                        control={
                            <Radio
                                checked={value === option.value}
                                value={option.value}
                                onChange={(event) => {
                                    if (event.target.checked) onChange(option.value);
                                }}
                            />
                        }
                    />
                ))}
            </RadioGroup>
        </FormControl>
    );
}
