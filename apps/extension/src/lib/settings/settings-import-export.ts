import { Validator } from 'jsonschema';
import { AsbplayerSettings } from './settings';
import { ensureConsistencyOnRead } from './settings-provider';
import { download, getCurrentTimeString } from '../util';
import { keyBindSchema, ankiFieldSchema, dictionaryTrackSchema, textSubtitleSettingsSchema } from './schema/components';
import { settingsSchema } from './schema/settings';

const ignoreKeys: (keyof AsbplayerSettings)[] = [
    'streamingPages', // Ignored due to security risk (e.g. disable CSP)
];

const withIgnoredKeysRemoved = (settings: any) => {
    const copy = { ...settings };
    for (const ignoreKey of ignoreKeys) {
        delete copy[ignoreKey];
    }
    return copy;
};

export const exportSettings = (settings: AsbplayerSettings) => {
    download(
        new Blob([JSON.stringify(withIgnoredKeysRemoved(settings))], { type: 'application/json' }),
        `savi-settings-${getCurrentTimeString()}.json`
    );
};

export const validateSettings = (settings: any) => {
    const copy = withIgnoredKeysRemoved(settings);
    const validator = new Validator();
    validator.addSchema(keyBindSchema);
    validator.addSchema(ankiFieldSchema);
    validator.addSchema(dictionaryTrackSchema);
    validator.addSchema(textSubtitleSettingsSchema);
    const result = validator.validate(copy, settingsSchema);
    validateAllKnownKeys(copy, []);

    if (!result.valid) {
        throw new Error('Settings validation failed: ' + JSON.stringify(result.errors));
    }

    return ensureConsistencyOnRead(copy as AsbplayerSettings);
};

const validateAllKnownKeys = (object: any, path: string[]) => {
    for (const key of Object.keys(object)) {
        const schema = schemaAtPath(settingsSchema, path);

        // Empty string is sentinel value for 'additional properties' which can have any key
        if (schema === undefined || (schema !== '' && !(key in schema))) {
            throw new Error(`Unknown key '${[...path, key].join('.')}'`);
        }

        const value = object[key];

        if (typeof value === 'object' && !Array.isArray(value)) {
            validateAllKnownKeys(value, [...path, key]);
        }
    }
};

const schemaAtPath = (schema: any, path: string[]) => {
    let value = schema['properties'];

    for (const key of path) {
        if (typeof value[key] === 'object' && 'additionalProperties' in value[key]) {
            return '';
        }

        value = value[key]?.['properties'] ?? schemaForRef(value[key]?.['$ref'])?.['properties'];

        if (value === undefined) {
            return undefined;
        }
    }

    return value;
};

const schemaForRef = (ref: string) => {
    if (ref === '/KeyBind') {
        return keyBindSchema;
    }

    if (ref === '/AnkiField') {
        return ankiFieldSchema;
    }

    if (ref === '/DictionaryTrack') {
        return dictionaryTrackSchema;
    }

    if (ref === '/TextSubtitleSettings') {
        return textSubtitleSettingsSchema;
    }

    return undefined;
};
