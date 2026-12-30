import Switch, { type SwitchProps } from '@mui/material/Switch';
import type { FormControlLabelProps } from '@mui/material/FormControlLabel';
import styled from '@mui/styles/styled';
import LabelWithHoverEffect from './LabelWithHoverEffect';

const JustifiedLabel = styled(LabelWithHoverEffect)(() => ({
    justifyContent: 'space-between',
    marginLeft: 0,
    marginRight: -8,
}));

interface Props {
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
    label,
    checked,
    disabled,
    onChange,
    variant = 'justified',
    color,
    sx,
    style,
}: Props) {
    const SwitchLabel = variant === 'plain' ? LabelWithHoverEffect : JustifiedLabel;
    return (
        <SwitchLabel
            label={label}
            labelPlacement="start"
            sx={sx}
            style={style}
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
