import MenuItem from '@mui/material/MenuItem';
import { useTranslation } from 'react-i18next';
import SettingsTextField from './SettingsTextField';

type Props = { trackCount: number } & (
    | { allowAll: true; track: number | 'all'; onTrackSelected: (track: number | 'all') => void }
    | { allowAll?: false; track: number; onTrackSelected: (track: number) => void }
);

export default function SubtitleTrackSelector({ trackCount, track, allowAll, onTrackSelected }: Props) {
    const { t } = useTranslation();

    return (
        <SettingsTextField
            select
            fullWidth
            color="primary"
            variant="outlined"
            size="small"
            label={t('settings.subtitleTrack')!}
            helperText={track === 'all' ? t('settings.subtitleTrackSelectorHelper') : undefined}
            value={track}
            onChange={({ target }) => {
                if (allowAll && target.value === 'all') onTrackSelected('all');
                else onTrackSelected(Number(target.value));
            }}
        >
            {allowAll && <MenuItem value="all">{t('settings.allSubtitleTracks')}</MenuItem>}
            {Array.from({ length: trackCount }, (_, i) => (
                <MenuItem key={i} value={i}>
                    {t('settings.subtitleTrackChoice', { trackNumber: i + 1 })}
                </MenuItem>
            ))}
        </SettingsTextField>
    );
}
