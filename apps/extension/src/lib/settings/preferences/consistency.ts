import {
    AnkiFieldSettings,
    AsbplayerSettings,
    KeyBindName,
    TokenReadingAnnotation,
    TokenFrequencyAnnotation,
    getFullyKnownTokenStatus,
    TokenStatus,
    TokenState,
} from '..';
import {
    defaultSettings,
    NUM_TOKEN_STATUSES,
    makeDefaultDictionaryTokenAnnotationConfigs,
    NUM_TOKEN_STATES,
    NUM_DICTIONARY_TRACKS,
} from './defaults';

type SettingsDeserializers = { [key in keyof AsbplayerSettings]: (serialized: string) => any };
export const settingsDeserializers: SettingsDeserializers = Object.fromEntries(
    Object.entries(defaultSettings).map(([key, value]) => {
        if (typeof value === 'string') {
            return [key, (s: string) => s];
        }

        if (typeof value === 'boolean') {
            return [key, (s: string) => s === 'true'];
        }

        if (typeof value === 'number') {
            return [key, (s: string) => Number(s)];
        }

        if (typeof value === 'object') {
            return [key, (s: string) => JSON.parse(s)];
        }

        throw new Error('Could not determine deserializer for setting');
    })
) as SettingsDeserializers;

export const deepEquals = (a: any, b: any) => {
    if (typeof a !== typeof b) {
        return false;
    }

    if (typeof a !== 'object') {
        return a === b;
    }

    const aKeys = Object.keys(a);
    const bKeys = Object.keys(b);

    if (a.length !== b.length) {
        return false;
    }

    for (const k of aKeys) {
        if (!deepEquals(a[k], b[k])) {
            return false;
        }
    }

    for (const k of bKeys) {
        if (!deepEquals(a[k], b[k])) {
            return false;
        }
    }

    return true;
};

export const ensureDictionaryTracksConsistency = ({ dictionaryTracks }: Partial<AsbplayerSettings>) => {
    if (!dictionaryTracks) return;
    const defaultTrack = defaultSettings.dictionaryTracks[0];
    const fullyKnownStatus = getFullyKnownTokenStatus();
    for (const dt of dictionaryTracks) {
        // Ensure dictionaryTokenStatusColors exists and has the correct length
        if (!dt.dictionaryTokenStatusColors) (dt as any).dictionaryTokenStatusColors = [];
        while (dt.dictionaryTokenStatusColors.length < NUM_TOKEN_STATUSES) {
            const color = defaultTrack.dictionaryTokenStatusColors[dt.dictionaryTokenStatusColors.length];
            dt.dictionaryTokenStatusColors.push(color);
        }
        while (dt.dictionaryTokenStatusColors.length > NUM_TOKEN_STATUSES) {
            dt.dictionaryTokenStatusColors.pop();
        }

        // Ensure dictionaryTokenStatusConfig exists and has the correct length
        if (!dt.dictionaryTokenStatusConfig) (dt as any).dictionaryTokenStatusConfig = [];
        while (dt.dictionaryTokenStatusConfig.length < NUM_TOKEN_STATUSES) {
            const config = {
                ...defaultTrack.dictionaryTokenStatusConfig[dt.dictionaryTokenStatusConfig.length],
                color: dt.dictionaryTokenStatusColors[dt.dictionaryTokenStatusConfig.length],
            };
            dt.dictionaryTokenStatusConfig.push(config);
        }
        while (dt.dictionaryTokenStatusConfig.length > NUM_TOKEN_STATUSES) {
            dt.dictionaryTokenStatusConfig.pop();
        }

        // Migrate dictionaryTokenStatusColors to dictionaryTokenStatusConfig, both are updated on settings change
        for (let i = 0; i < NUM_TOKEN_STATUSES; ++i) {
            if (dt.dictionaryTokenStatusConfig[i].color !== dt.dictionaryTokenStatusColors[i]) {
                dt.dictionaryTokenStatusConfig[i] = {
                    ...dt.dictionaryTokenStatusConfig[i],
                    color: dt.dictionaryTokenStatusColors[i],
                };
            }
        }
        if (dt.dictionaryTokenStatusConfig[fullyKnownStatus].display !== dt.dictionaryColorizeFullyKnownTokens) {
            dt.dictionaryTokenStatusConfig[fullyKnownStatus] = {
                ...dt.dictionaryTokenStatusConfig[fullyKnownStatus],
                display: dt.dictionaryColorizeFullyKnownTokens,
            };
        }

        // Ensure dictionaryTokenAnnotationConfig exists
        if (!dt.dictionaryTokenAnnotationConfig) {
            const config = makeDefaultDictionaryTokenAnnotationConfigs();

            // Migrate dictionaryColorizeOnHoverOnly to dictionaryTokenAnnotationConfig
            config.video.color.onHoverEnabled = dt.dictionaryColorizeOnHoverOnly;
            config.video.reading.onHoverEnabled = dt.dictionaryColorizeOnHoverOnly;
            config.video.frequency.onHoverEnabled = dt.dictionaryColorizeOnHoverOnly;

            // Migrate dictionaryTokenReadingAnnotation to dictionaryTokenAnnotationConfig
            if (dt.dictionaryTokenReadingAnnotation === TokenReadingAnnotation.ALWAYS) {
                config.onStatuses.forEach((s) => (s.reading = true));
                config.onStates[TokenState.IGNORED].reading = true;
            } else if (dt.dictionaryTokenReadingAnnotation === TokenReadingAnnotation.LEARNING_OR_BELOW) {
                for (let tokenStatus: TokenStatus = 0; tokenStatus <= TokenStatus.LEARNING; ++tokenStatus) {
                    config.onStatuses[tokenStatus].reading = true;
                }
            } else if (dt.dictionaryTokenReadingAnnotation === TokenReadingAnnotation.UNKNOWN_OR_BELOW) {
                for (let tokenStatus: TokenStatus = 0; tokenStatus <= TokenStatus.UNKNOWN; ++tokenStatus) {
                    config.onStatuses[tokenStatus].reading = true;
                }
            }
            if (dt.dictionaryDisplayIgnoredTokenReadings) config.onStates[TokenState.IGNORED].reading = true;

            // Migrate dictionaryTokenFrequencyAnnotation to dictionaryTokenAnnotationConfig
            if (dt.dictionaryTokenFrequencyAnnotation === TokenFrequencyAnnotation.ALWAYS) {
                config.onStatuses.forEach((s) => (s.frequency = true));
                config.onStates[TokenState.IGNORED].frequency = true;
            } else if (dt.dictionaryTokenFrequencyAnnotation === TokenFrequencyAnnotation.UNCOLLECTED_ONLY) {
                config.onStatuses[TokenStatus.UNCOLLECTED].frequency = true;
            }

            (dt as any).dictionaryTokenAnnotationConfig = config;
        }
        if (dt.dictionaryTokenAnnotationConfig.colorizeEnabled !== dt.dictionaryColorizeSubtitles) {
            dt.dictionaryTokenAnnotationConfig.colorizeEnabled = dt.dictionaryColorizeSubtitles;
        }

        // Ensure dictionaryTokenAnnotationConfig has the correct length
        while (dt.dictionaryTokenAnnotationConfig.onStatuses.length < NUM_TOKEN_STATUSES) {
            dt.dictionaryTokenAnnotationConfig.onStatuses.push({
                reading: false,
                frequency: false,
                pitchAccent: false,
            });
        }
        while (dt.dictionaryTokenAnnotationConfig.onStatuses.length > NUM_TOKEN_STATUSES) {
            dt.dictionaryTokenAnnotationConfig.onStatuses.pop();
        }
        while (dt.dictionaryTokenAnnotationConfig.onStates.length < NUM_TOKEN_STATES) {
            dt.dictionaryTokenAnnotationConfig.onStates.push({
                reading: false,
                frequency: false,
                pitchAccent: false,
            });
        }
        while (dt.dictionaryTokenAnnotationConfig.onStates.length > NUM_TOKEN_STATES) {
            dt.dictionaryTokenAnnotationConfig.onStates.pop();
        }

        // Default for new settings
        if (!dt.dictionaryYomitanParser) (dt as any).dictionaryYomitanParser = defaultTrack.dictionaryYomitanParser;
        if (dt.dictionaryAutoGenerateStatistics === undefined) {
            (dt as any).dictionaryAutoGenerateStatistics = defaultTrack.dictionaryAutoGenerateStatistics;
        }
        if (dt.dictionaryWaniKaniApiToken === undefined) {
            (dt as any).dictionaryWaniKaniApiToken = defaultTrack.dictionaryWaniKaniApiToken;
        }
        if (dt.dictionaryMatchAcrossScripts === undefined) {
            (dt as any).dictionaryMatchAcrossScripts = defaultTrack.dictionaryMatchAcrossScripts;
        }
    }
    while (dictionaryTracks.length < NUM_DICTIONARY_TRACKS) {
        dictionaryTracks.push(defaultTrack);
    }
    while (dictionaryTracks.length > NUM_DICTIONARY_TRACKS) {
        dictionaryTracks.pop();
    }
};

export const ensureConsistencyOnRead = (settings: Partial<AsbplayerSettings>) => {
    ensureDictionaryTracksConsistency(settings);

    let keyBindSetModified = false;
    let newKeyBindSet: any = {};
    let ankiFieldSettingsModified = false;
    let newAnkiFieldSettings: any = {};

    if (settings.keyBindSet !== undefined) {
        const keyBindSet = settings.keyBindSet;

        for (const key of Object.keys(defaultSettings.keyBindSet)) {
            const keyBindName = key as KeyBindName;

            if (keyBindSet[keyBindName] === undefined) {
                newKeyBindSet[keyBindName] = defaultSettings.keyBindSet[keyBindName];
                keyBindSetModified = true;
            } else {
                newKeyBindSet[keyBindName] = keyBindSet[keyBindName];
            }
        }
    }

    if (settings.ankiFieldSettings !== undefined) {
        const ankiFieldSettings = settings.ankiFieldSettings;

        for (const key of Object.keys(defaultSettings.ankiFieldSettings)) {
            const fieldName = key as keyof AnkiFieldSettings;

            if (ankiFieldSettings[fieldName] === undefined) {
                newAnkiFieldSettings[fieldName] = defaultSettings.ankiFieldSettings[fieldName];
                ankiFieldSettingsModified = true;
            } else {
                newAnkiFieldSettings[fieldName] = ankiFieldSettings[fieldName];
            }
        }
    }

    if (!ankiFieldSettingsModified && !keyBindSetModified) {
        return settings;
    }

    return { ...settings, ...{ ankiFieldSettings: newAnkiFieldSettings }, ...{ keyBindSet: newKeyBindSet } };
};
