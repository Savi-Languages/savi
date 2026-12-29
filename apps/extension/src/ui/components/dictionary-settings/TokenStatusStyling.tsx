import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import InputAdornment from '@mui/material/InputAdornment';
import Stack from '@mui/material/Stack';
import Switch from '@mui/material/Switch';
import TextField from '@mui/material/TextField';
import { useTheme } from '@mui/material/styles';
import {
    AsbplayerSettings,
    getFullyKnownTokenStatus,
    NUM_TOKEN_STATUSES,
    TokenStatusConfig,
    textSubtitleSettingsForTrack,
    TextSubtitleSettings,
    TokenStatus,
    TokenState,
    TokenAnnotationConfigTarget,
    tokenAnnotationStyleValues,
} from '@/lib/settings';
import SwitchLabelWithHoverEffect from '../SwitchLabelWithHoverEffect';
import SettingsTextField from '../SettingsTextField';
import { computeStyles, hex2ToPercent, percentToHex2 } from '@/lib/util';
import { computeRichText, getAnnotationsForRender, InternalToken } from '@/lib/subtitle-annotations';
import AnnotatedSubtitleText from '../AnnotatedSubtitleText';
import { subtitlePreviewBackground } from '../subtitle-preview-background';
import type { TrackEditorProps } from './types';

// These values show all digits with an increasing number of digits
const statusFrequencies = {
    [TokenStatus.MATURE]: 1,
    [TokenStatus.YOUNG]: 23,
    [TokenStatus.GRADUATED]: 456,
    [TokenStatus.LEARNING]: 7890,
    [TokenStatus.UNKNOWN]: 12345,
    [TokenStatus.UNCOLLECTED]: 678901,
};

// The Japanese localization should use the correct pitch accent rather than the demo
const readingPitchAccents: Record<string, string> = {
    じゅくち: 'HLL',
    みじゅく: 'LHH',
    がくしゅうかんりょう: 'LHHHHHHH',
    がくしゅうちゅう: 'LHHHHH',
    しんき: 'HLL',
    みしゅうしゅう: 'LHHHH',
    むし: 'HL',
};

// These are demo values of the main pitch patterns
const statusPitchAccents = {
    [TokenStatus.MATURE]: 'LHHHHHHHHHHHHHHHHHHH',
    [TokenStatus.YOUNG]: 'HLLLLLLLLLLLLLLLLLLL',
    [TokenStatus.GRADUATED]: 'LHHLLLLLLLLLLLLLLLLLL',
    [TokenStatus.LEARNING]: 'LHHHHHHHHHHHHHHHHHHH',
    [TokenStatus.UNKNOWN]: 'HLLLLLLLLLLLLLLLLLLL',
    [TokenStatus.UNCOLLECTED]: 'LHLLLLLLLLLLLLLLLLLL',
};

interface TokenStatusStylingProps extends TrackEditorProps {
    settings: AsbplayerSettings;
    selectedDictionaryTrack: number;
    tokenAnnotationTarget: TokenAnnotationConfigTarget;
    supportsDictionaryTokenStatusDisplayAlpha: boolean;
}

export function TokenStatusStyling({
    selectedDictionary,
    updateTrack,
    settings,
    selectedDictionaryTrack,
    tokenAnnotationTarget,
    supportsDictionaryTokenStatusDisplayAlpha,
}: TokenStatusStylingProps) {
    const { t } = useTranslation();
    const tokenStylingToHide = useMemo(() => {
        if (selectedDictionary.dictionaryColorizeFullyKnownTokens) return;
        return getFullyKnownTokenStatus();
    }, [selectedDictionary.dictionaryColorizeFullyKnownTokens]);
    const subtitleStyles = useMemo(
        () => computeStyles(textSubtitleSettingsForTrack(settings, selectedDictionaryTrack) as TextSubtitleSettings),
        [settings, selectedDictionaryTrack]
    );
    const theme = useTheme();

    return (
        <>
            {supportsDictionaryTokenStatusDisplayAlpha ? (
                <Stack spacing={1}>
                    {[...Array(NUM_TOKEN_STATUSES).keys()].map((i) => {
                        const tokenStatus: TokenStatus = NUM_TOKEN_STATUSES - 1 - i;
                        const { display, color, alpha } = selectedDictionary.dictionaryTokenStatusConfig[tokenStatus];
                        const updateTokenStatusConfig = (newConfig: TokenStatusConfig) => {
                            const newConfigs = [...selectedDictionary.dictionaryTokenStatusConfig];
                            newConfigs[tokenStatus] = newConfig;
                            updateTrack({
                                dictionaryTokenStatusConfig: newConfigs,
                                dictionaryTokenStatusColors: newConfigs.map((config) => config.color),
                                dictionaryColorizeFullyKnownTokens: newConfigs[getFullyKnownTokenStatus()].display,
                            });
                        };

                        // Create a dummy token for previewing the styles
                        const localizedMaturity = t(`settings.dictionaryTokenStatus${tokenStatus}`);
                        const localizedReading = t(`settings.dictionaryTokenStatusReading${tokenStatus}`);
                        const token: InternalToken = {
                            pos: [0, localizedMaturity.length],
                            status: tokenStatus,
                            states: [],
                            readings: [
                                {
                                    pos: [0, localizedMaturity.length],
                                    reading: localizedReading,
                                },
                            ],
                            frequency: statusFrequencies[tokenStatus],
                            pitchAccent: readingPitchAccents[localizedReading] ?? statusPitchAccents[tokenStatus],
                            __internal: true,
                        };
                        const tokens: InternalToken[] = [token];
                        let text = localizedMaturity;
                        if (tokenStatus === getFullyKnownTokenStatus()) {
                            const ignoredText = t('settings.dictionaryTokenStateIgnored');
                            const ignoredReading = t('settings.dictionaryTokenStateIgnoredReading');
                            const ignoredStart = localizedMaturity.length + 1;
                            text = `${localizedMaturity}·${ignoredText}`;
                            tokens.push({
                                pos: [localizedMaturity.length, ignoredStart],
                                status: tokenStatus,
                                states: [],
                                readings: [],
                                __internal: true,
                            });
                            tokens.push({
                                pos: [ignoredStart, text.length],
                                status: tokenStatus,
                                states: [TokenState.IGNORED],
                                readings: [
                                    {
                                        pos: [0, ignoredText.length],
                                        reading: ignoredReading,
                                    },
                                ],
                                frequency: statusFrequencies[tokenStatus],
                                pitchAccent: readingPitchAccents[ignoredReading] ?? statusPitchAccents[tokenStatus],
                                __internal: true,
                            });
                        }

                        const dt = selectedDictionary;
                        const ta = getAnnotationsForRender(dt, tokenAnnotationTarget);

                        const richText = ta.isRichTextEnabled
                            ? computeRichText(
                                  text,
                                  { tokens },
                                  {
                                      dt,
                                      enabledAnnotations: ta.richTextEnabledAnnotations,
                                      allowAsciiReading: true,
                                  }
                              )
                            : undefined;

                        const richTextOnHover = ta.isRichTextOnHoverEnabled
                            ? computeRichText(
                                  text,
                                  { tokens },
                                  {
                                      dt,
                                      enabledAnnotations: ta.richTextOnHoverEnabledAnnotations,
                                      allowAsciiReading: true,
                                  }
                              )
                            : undefined;

                        const previewAnnotationConfig = dt.dictionaryTokenAnnotationConfig[tokenAnnotationTarget];

                        return (
                            <Stack key={i} direction="row" sx={{ margin: 0, padding: 0, opacity: display ? 1 : 0.5 }}>
                                <Stack
                                    sx={{
                                        width: '100%',
                                        ...tokenAnnotationStyleValues(previewAnnotationConfig),
                                        '& .asb-token-highlight:hover': {
                                            backgroundColor: 'rgb(0, 123, 255)', // Necessary so highlight works without focus
                                        },
                                    }}
                                    spacing={1}
                                >
                                    <div
                                        style={{
                                            ...subtitleStyles,
                                            fontSize: 24,
                                            width: '100%',
                                            display: 'flex',
                                            alignItems: 'center',
                                            justifyContent: 'space-between',
                                            flexShrink: 0,
                                            ...subtitlePreviewBackground(theme.palette.action.disabledBackground),
                                        }}
                                    >
                                        <AnnotatedSubtitleText
                                            as="div"
                                            style={{ padding: theme.spacing(1) }}
                                            className="asb-subtitles"
                                            text={text}
                                            richText={richText}
                                            richTextOnHover={richTextOnHover}
                                        />
                                        <Switch
                                            sx={{ position: 'relative', left: 0 }}
                                            checked={display}
                                            onChange={(e) =>
                                                updateTokenStatusConfig({
                                                    ...selectedDictionary.dictionaryTokenStatusConfig[tokenStatus],
                                                    display: e.target.checked,
                                                })
                                            }
                                        />
                                    </div>
                                    <Stack direction="row" spacing={1} sx={{ flexGrow: 1, alignItems: 'center' }}>
                                        <TextField
                                            type="color"
                                            sx={{ width: '50%' }}
                                            value={color}
                                            color="primary"
                                            disabled={!display}
                                            onChange={(e) =>
                                                updateTokenStatusConfig({
                                                    ...selectedDictionary.dictionaryTokenStatusConfig[tokenStatus],
                                                    color: e.target.value,
                                                })
                                            }
                                        />
                                        <TextField
                                            type="number"
                                            label={t('settings.dictionaryTokenStatusAlpha')}
                                            sx={{ flexGrow: 1 }}
                                            value={Math.round(hex2ToPercent(alpha) * 100)}
                                            disabled={!display}
                                            onChange={(e) => {
                                                const parsed = Number(e.target.value);
                                                if (Number.isNaN(parsed)) return;
                                                updateTokenStatusConfig({
                                                    ...selectedDictionary.dictionaryTokenStatusConfig[tokenStatus],
                                                    alpha: percentToHex2(Math.max(0, Math.min(100, parsed)) / 100),
                                                });
                                            }}
                                            slotProps={{
                                                htmlInput: { min: 0, max: 100, step: 1 },
                                                input: {
                                                    endAdornment: <InputAdornment position="end">%</InputAdornment>,
                                                },
                                            }}
                                        />
                                    </Stack>
                                </Stack>
                            </Stack>
                        );
                    })}
                </Stack>
            ) : (
                <>
                    <SwitchLabelWithHoverEffect
                        control={
                            <Switch
                                checked={selectedDictionary.dictionaryColorizeFullyKnownTokens}
                                onChange={(e) => {
                                    const fullyKnownStatus = getFullyKnownTokenStatus();
                                    const newConfigs = [...selectedDictionary.dictionaryTokenStatusConfig];

                                    newConfigs[fullyKnownStatus] = {
                                        ...newConfigs[fullyKnownStatus],
                                        display: e.target.checked,
                                    };
                                    updateTrack({
                                        dictionaryColorizeFullyKnownTokens: e.target.checked,
                                        dictionaryTokenStatusConfig: newConfigs,
                                    });
                                }}
                            />
                        }
                        label={t('settings.dictionaryColorizeFullyKnownTokens')}
                        labelPlacement="start"
                    />
                    {[...Array(NUM_TOKEN_STATUSES).keys()].map((i) => {
                        const tokenStatus: TokenStatus = NUM_TOKEN_STATUSES - 1 - i;
                        if (tokenStatus === tokenStylingToHide) return null;
                        return (
                            <SettingsTextField
                                key={i}
                                type="color"
                                label={t(`settings.dictionaryTokenStatus${tokenStatus}`)}
                                fullWidth
                                value={selectedDictionary.dictionaryTokenStatusColors[tokenStatus]}
                                color="primary"
                                onChange={(e) => {
                                    const newColors = [...selectedDictionary.dictionaryTokenStatusColors];
                                    newColors[tokenStatus] = e.target.value;
                                    const newConfigs = [...selectedDictionary.dictionaryTokenStatusConfig];
                                    newConfigs[tokenStatus] = {
                                        ...newConfigs[tokenStatus],
                                        color: e.target.value,
                                    };

                                    updateTrack({
                                        dictionaryTokenStatusColors: newColors,
                                        dictionaryTokenStatusConfig: newConfigs,
                                    });
                                }}
                            />
                        );
                    })}
                </>
            )}
        </>
    );
}
