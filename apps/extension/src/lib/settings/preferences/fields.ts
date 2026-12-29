import {
    AnkiField,
    AnkiFieldSettings,
    AnkiSettings,
    SubtitleSettings,
    TextSubtitleSettings,
    textSubtitleSettingsKeys,
} from '..';
import { deepEquals } from './consistency';

export interface AnkiFieldUiModel {
    key: string;
    field: AnkiField;
    custom: boolean;
}

const ankiFieldEntries = (
    fieldsMap: Record<string, AnkiField> | AnkiFieldSettings,
    custom: boolean
): AnkiFieldUiModel[] => {
    return Object.entries(fieldsMap).map(([key, value]) => ({
        key,
        field: value as AnkiField,
        custom,
    }));
};

const sortedAnkiFields = (models: AnkiFieldUiModel[]) => {
    return models.sort((a, b) => {
        const left = a.field;
        const right = b.field;

        if (left.order < right.order) {
            return -1;
        }

        if (left.order > right.order) {
            return 1;
        }

        return 0;
    });
};

export const sortedAnkiFieldModels = (settings: AnkiSettings): AnkiFieldUiModel[] => {
    let last = Math.max(
        ...Object.values({ ...settings.ankiFieldSettings, ...settings.customAnkiFieldSettings }).map((f) => f.order)
    );
    return sortedAnkiFields([
        ...ankiFieldEntries(settings.ankiFieldSettings, false),
        ...ankiFieldEntries(
            Object.fromEntries(
                Object.keys(settings.customAnkiFields).map((name) => [
                    name,
                    settings.customAnkiFieldSettings[name] ?? { order: ++last, display: true },
                ])
            ),
            true
        ),
    ]);
};

export const allTextSubtitleSettings = (subtitleSettings: SubtitleSettings) => {
    const textSettings: TextSubtitleSettings[] = [];

    for (let i = 0; i <= subtitleSettings.subtitleTracksV2.length; ++i) {
        textSettings.push(textSubtitleSettingsForTrack(subtitleSettings, i) as TextSubtitleSettings);
    }

    return textSettings;
};

export const textSubtitleSettingsForTrack = (
    subtitleSettings: SubtitleSettings,
    track?: number
): Partial<TextSubtitleSettings> | TextSubtitleSettings => {
    if (track === undefined) {
        const valuesAllSame = (k: keyof TextSubtitleSettings) => {
            const val = subtitleSettings[k];

            for (const track of subtitleSettings.subtitleTracksV2) {
                if (!deepEquals(track[k], val)) {
                    return false;
                }
            }

            return true;
        };

        let mergedSettings: any = {};

        for (const key of textSubtitleSettingsKeys) {
            if (valuesAllSame(key)) {
                mergedSettings[key] = subtitleSettings[key];
            } else {
                mergedSettings[key] = undefined;
            }
        }

        return mergedSettings as Partial<TextSubtitleSettings>;
    }

    if (track === 0 || track > subtitleSettings.subtitleTracksV2.length) {
        return Object.fromEntries(
            textSubtitleSettingsKeys.map((k) => [k, subtitleSettings[k]])
        ) as unknown as TextSubtitleSettings;
    }

    return subtitleSettings.subtitleTracksV2[track - 1] as TextSubtitleSettings;
};

export const textSubtitleSettingsForPreview = (settings: SubtitleSettings, track?: number): TextSubtitleSettings[] => {
    const selected = textSubtitleSettingsForTrack(settings, track);
    // Alignment affects cue placement, so it does not split a preview.
    const differs = textSubtitleSettingsKeys.some((key) => key !== 'subtitleAlignment' && selected[key] === undefined);
    return differs ? allTextSubtitleSettings(settings) : [selected as TextSubtitleSettings];
};

export const changeForTextSubtitleSetting = (
    updates: Partial<TextSubtitleSettings>,
    subtitleSettings: SubtitleSettings,
    track?: number
) => {
    if (track === undefined) {
        // Change settings for all tracks
        const newSubtitleTracks = [];

        for (let i = 0; i < subtitleSettings.subtitleTracksV2.length; ++i) {
            newSubtitleTracks.push({ ...subtitleSettings.subtitleTracksV2[i], ...updates });
        }

        return {
            ...updates,
            subtitleTracksV2: newSubtitleTracks,
        };
    }

    if (track === 0) {
        // Change setting for track 0 (top-level settings object)
        return { ...updates };
    }

    // Change setting for track >= 1 (nested subtitleTracks setting)
    const newSubtitleTracks = [...subtitleSettings.subtitleTracksV2];
    const firstTrack = textSubtitleSettingsForTrack(subtitleSettings, 0) as TextSubtitleSettings;

    while (newSubtitleTracks.length < track) {
        newSubtitleTracks.push(firstTrack);
    }

    newSubtitleTracks[track - 1] = {
        ...newSubtitleTracks[track - 1],
        ...updates,
    };

    let removeFromEnd = 0;

    for (let i = newSubtitleTracks.length - 1; i >= 0; --i) {
        if (!deepEquals(firstTrack, newSubtitleTracks[i])) {
            break;
        }

        ++removeFromEnd;
    }

    if (removeFromEnd > 0) {
        newSubtitleTracks.splice(newSubtitleTracks.length - removeFromEnd);
    }

    return { subtitleTracksV2: newSubtitleTracks };
};

export const textSubtitleSettingsAreDirty = (settings: SubtitleSettings, track: number) => {
    return (
        track !== 0 &&
        !deepEquals(textSubtitleSettingsForTrack(settings, 0), textSubtitleSettingsForTrack(settings, track))
    );
};
