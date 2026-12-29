import List from '@mui/material/List';
import ListItemButton from '@mui/material/ListItemButton';
import ListItemText from '@mui/material/ListItemText';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import { useTranslation } from 'react-i18next';
import type { SaviOpenSubtitlesSearchResult } from '@/savi/messages';

export function OpenSubtitleResults({
    results,
    onImport,
    busy,
}: {
    results: SaviOpenSubtitlesSearchResult[];
    onImport: (result: SaviOpenSubtitlesSearchResult) => Promise<void>;
    busy: boolean;
}) {
    const { t } = useTranslation();
    return (
        <Stack spacing={1} sx={{ flex: 1, minWidth: 0 }}>
            <Typography variant="subtitle1" sx={{ flexGrow: 1 }}>
                {t('onlineSubtitleSources.availableFiles')} ({results.length})
            </Typography>
            {results.length === 0 ? (
                <Typography variant="body2" color="textSecondary">
                    {t('onlineSubtitleSources.noFiles')}
                </Typography>
            ) : (
                <List
                    dense
                    sx={{
                        maxHeight: 320,
                        overflow: 'auto',
                        border: '1px solid',
                        borderColor: 'divider',
                    }}
                >
                    {results.map((result) => (
                        <ListItemButton key={result.fileId} onClick={() => onImport(result)} disabled={busy}>
                            <ListItemText
                                primary={result.fileName}
                                secondary={[
                                    result.language?.toUpperCase(),
                                    // The release name is often
                                    // the only clue that an
                                    // entry is not the language
                                    // its tag claims (SV-44).
                                    result.release,
                                    result.downloadCount !== undefined
                                        ? t('onlineSubtitleSources.downloadCount', {
                                              count: result.downloadCount,
                                          })
                                        : undefined,
                                ]
                                    .filter(Boolean)
                                    .join(' · ')}
                            />
                        </ListItemButton>
                    ))}
                </List>
            )}
        </Stack>
    );
}
