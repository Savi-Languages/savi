import { useTranslation } from 'react-i18next';
import AddItemAdornment from '../AddItemAdornment';
import InputAdornment from '@mui/material/InputAdornment';
import IconButton from '@mui/material/IconButton';
import DeleteIcon from '@mui/icons-material/Delete';
import { isNumeric } from '@/lib/util';
import { CustomStyle } from '@/lib/settings';
import Autocomplete from '@mui/material/Autocomplete';
import SettingsTextField from '../SettingsTextField';

// Filter out keys that look like '0', '1', ... as those are invalid
export const cssStyles = Object.keys(document.body.style).filter((s) => !isNumeric(s));

interface AddCustomStyleProps {
    styleKey: string;
    onStyleKey: (styleKey: string) => void;
    onAddCustomStyle: (styleKey: string) => void;
}

export function AddCustomStyle({ styleKey, onStyleKey, onAddCustomStyle }: AddCustomStyleProps) {
    const { t } = useTranslation();
    return (
        <Autocomplete
            options={cssStyles}
            value={styleKey}
            fullWidth
            disableClearable
            clearOnEscape
            clearOnBlur
            forcePopupIcon={false}
            onReset={() => onStyleKey('')}
            onChange={(event, newValue) => {
                onStyleKey(newValue ?? '');
            }}
            renderInput={(params) => (
                <SettingsTextField
                    placeholder={t('settings.styleKey')!}
                    label={t('settings.addCustomCss')}
                    color="primary"
                    {...params}
                    InputProps={{
                        ...params.InputProps,
                        endAdornment: (
                            <AddItemAdornment
                                disabled={cssStyles.find((s) => s === styleKey) === undefined}
                                onClick={() => {
                                    onAddCustomStyle(styleKey);
                                    onStyleKey(cssStyles[0]);
                                }}
                            />
                        ),
                    }}
                />
            )}
        />
    );
}

interface CustomStyleSettingProps {
    customStyle: CustomStyle;
    onCustomStyle: (style: CustomStyle) => void;
    onDelete: () => void;
}

export function CustomStyleSetting({ customStyle, onCustomStyle, onDelete }: CustomStyleSettingProps) {
    const { t } = useTranslation();

    return (
        <SettingsTextField
            color="primary"
            label={t('settings.customCssField', { styleKey: customStyle.key })}
            placeholder={t('settings.styleValue')!}
            value={customStyle.value}
            onChange={(e) => onCustomStyle({ key: customStyle.key, value: e.target.value })}
            slotProps={{
                input: {
                    endAdornment: (
                        <InputAdornment position="end">
                            <IconButton onClick={onDelete}>
                                <DeleteIcon fontSize="small" />
                            </IconButton>
                        </InputAdornment>
                    ),
                },
            }}
        />
    );
}
