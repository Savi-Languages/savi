import { AsbplayerSettings, CustomAnkiFieldSettings } from './';
import { defaultSettings } from './preferences/defaults';
import { deepEquals, ensureConsistencyOnRead, ensureDictionaryTracksConsistency } from './preferences/consistency';
export { defaultSettings, NUM_DICTIONARY_TRACKS, NUM_TOKEN_STATUSES, NUM_TOKEN_STATES } from './preferences/defaults';
export {
    type AnkiFieldUiModel,
    sortedAnkiFieldModels,
    allTextSubtitleSettings,
    textSubtitleSettingsForTrack,
    textSubtitleSettingsForPreview,
    changeForTextSubtitleSetting,
    textSubtitleSettingsAreDirty,
} from './preferences/fields';
export { settingsDeserializers, ensureConsistencyOnRead } from './preferences/consistency';

type SettingsKey = keyof AsbplayerSettings;

const complexValuedKeys = Object.fromEntries(
    Object.keys(defaultSettings)
        .filter((k) => typeof defaultSettings[k as SettingsKey] === 'object')
        .map((k) => [k, true])
);

export class SettingsProvider {
    private _storage: SettingsStorage;
    private _complexValues: { [key: string]: any } = {};

    constructor(storage: SettingsStorage) {
        this._storage = storage;
    }

    async getAll(): Promise<AsbplayerSettings> {
        return this.get(Object.keys(defaultSettings) as SettingsKey[]);
    }

    async getSingle<K extends keyof AsbplayerSettings>(key: K): Promise<AsbplayerSettings[K]> {
        const vals = (await this.get([key])) as Partial<AsbplayerSettings>;
        const val = vals[key];
        return val as AsbplayerSettings[K];
    }

    async get<K extends keyof AsbplayerSettings>(keys: K[]): Promise<Pick<AsbplayerSettings, K>> {
        let parameters: Partial<AsbplayerSettings> = {};

        for (const key of keys) {
            parameters[key] = defaultSettings[key];
        }

        const data = await this._storage.get(parameters);
        const result: any = {};

        for (const key in parameters) {
            const value = (data && data[key as SettingsKey]) ?? defaultSettings[key as SettingsKey];

            if (complexValuedKeys[key]) {
                const lastValue = this._complexValues[key as SettingsKey];

                if (lastValue !== undefined && deepEquals(lastValue, value)) {
                    result[key] = lastValue;
                } else {
                    this._complexValues[key as SettingsKey] = value;
                    result[key] = value;
                }
            } else {
                result[key] = value;
            }
        }

        return ensureConsistencyOnRead(result) as Pick<AsbplayerSettings, K>;
    }

    async set(settings: Partial<AsbplayerSettings>): Promise<void> {
        await this._storage.set(await this._ensureConsistencyOnWrite(settings));
    }

    private async _ensureConsistencyOnWrite(settings: Partial<AsbplayerSettings>) {
        ensureDictionaryTracksConsistency(settings);

        if (settings.customAnkiFields === undefined) {
            return settings;
        }
        const customAnkiFieldSettings =
            settings.customAnkiFieldSettings ??
            ((
                await this._storage.get({
                    customAnkiFieldSettings: defaultSettings.customAnkiFieldSettings,
                })
            ).customAnkiFieldSettings as CustomAnkiFieldSettings);

        let modifyCustomAnkiFieldSettings = false;

        for (const key of Object.keys(customAnkiFieldSettings)) {
            if (!(key in settings.customAnkiFields)) {
                delete customAnkiFieldSettings[key];
                modifyCustomAnkiFieldSettings = true;
            }
        }

        if (modifyCustomAnkiFieldSettings) {
            return { ...settings, customAnkiFieldSettings };
        }

        return settings;
    }

    async activeProfile() {
        return await this._storage.activeProfile();
    }

    async setActiveProfile(name: string | undefined) {
        await this._storage.setActiveProfile(name);
    }

    async profiles() {
        return await this._storage.profiles();
    }

    async addProfile(name: string) {
        await this._storage.addProfile(name);
    }

    async removeProfile(name: string) {
        await this._storage.removeProfile(name);
    }
}

export type AsbplayerSettingsProfile<P extends string> = {
    [K in keyof AsbplayerSettings as K extends string ? `_prof_${P}_${K}` : never]: AsbplayerSettings[K];
};

const keyPrefix = (profile: string) => {
    return `_prof_${profile}_`;
};

export const prefixKey = (key: string, profile: string) => {
    return `${keyPrefix(profile)}${key}`;
};

export const unprefixKey = (key: string, profile: string) => {
    return (key as string).substring(profile.length + 7);
};

export const prefixedSettings = <P extends string>(
    settings: Partial<AsbplayerSettings>,
    profile: P
): Partial<AsbplayerSettingsProfile<P>> => {
    const prefixed: any = {};

    for (const key of Object.keys(settings)) {
        prefixed[prefixKey(key as keyof AsbplayerSettings, profile)] = settings[key as keyof AsbplayerSettings];
    }

    return prefixed;
};

export const unprefixedSettings = <P extends string>(settings: Partial<AsbplayerSettingsProfile<P>>, profile: P) => {
    const unprefixed: any = {};

    for (const key of Object.keys(settings)) {
        const unprefixedKey = unprefixKey(key as keyof AsbplayerSettingsProfile<P>, profile);
        unprefixed[unprefixedKey] = settings[key as keyof AsbplayerSettingsProfile<P>];
    }

    return unprefixed;
};

export interface Profile {
    name: string;
}

export interface SettingsStorage {
    get: (keysAndDefaults: Partial<AsbplayerSettings>) => Promise<Partial<AsbplayerSettings>>;
    set: (settings: Partial<AsbplayerSettings>) => Promise<void>;

    activeProfile: () => Promise<Profile | undefined>;
    setActiveProfile: (name: string | undefined) => Promise<void>;
    profiles: () => Promise<Profile[]>;
    addProfile: (name: string) => Promise<void>;
    removeProfile: (name: string) => Promise<void>;
}
