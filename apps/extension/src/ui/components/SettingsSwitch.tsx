import Switch, { type SwitchProps } from '@mui/material/Switch';
import type { FormControlLabelProps } from '@mui/material/FormControlLabel';
import type { Ref } from 'react';
import styled from '@mui/styles/styled';
import LabelWithHoverEffect from './LabelWithHoverEffect';

const JustifiedLabel = styled(LabelWithHoverEffect)(() => ({
    justifyContent: 'space-between',
    marginLeft: 0,
    marginRight: -8,
}));

interface Props {
    ref?: Ref<HTMLLabelElement>;
    label: FormControlLabelProps['label'];
    checked: boolean;
    disabled?: boolean;
    onChange: (checked: boolean) => void;
    variant?: 'plain' | 'justified';
    color?: SwitchProps['color'];
    sx?: FormControlLabelProps['sx'];
    style?: FormControlLabelProps['style'];
}

export default function SettingsSwitch({
    checked,
    disabled,
    onChange,
    variant = 'justified',
    color,
    ...labelProps
}: Props) {
    const SwitchLabel = variant === 'plain' ? LabelWithHoverEffect : JustifiedLabel;
    // Tooltip injects its anchor ref and event handlers into this child.
    return (
        <SwitchLabel
            {...labelProps}
            labelPlacement="start"
            control={
                <Switch
                    checked={checked}
                    disabled={disabled}
                    color={color}
                    onChange={(event) => onChange(event.target.checked)}
                />
            }
        />
    );
}
