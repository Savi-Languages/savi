import { LocalizationConfig, fetchExtensionConfig } from './extension-config';
import {
    SettingsProvider,
    SubtitleListPreference,
    supportedLanguages as defaultSupportedLanguages,
} from '@project/common/settings';
import { ExtensionSettingsStorage } from './extension-settings-storage';
import type { PublicPath } from 'wxt/browser';

const stringsKeyForLang = (lang: string) => `locStrings-${lang}`;
const versionKeyForLang = (lang: string) => `locVersion-${lang}`;
const settings = new SettingsProvider(new ExtensionSettingsStorage());

export interface Localization {
    lang: string;
    strings: any;
}

export const fetchLocalization = async (lang: string): Promise<Localization> => {
    // Product copy ships with Savi. Upstream remotely cached strings can be
    // older than this build and must never replace Savi branding or new keys.
    // Retain remote locales only for languages not included in this release.
    return (
        (await bundledStringsForLang(lang)) ??
        (await cachedStringsForLang(lang)) ??
        (await bundledStringsForLang('en'))!
    );
};

const companionEnabled = async () =>
    (await settings.getSingle('streamingSubtitleListPreference')) === SubtitleListPreference.app;

export const fetchSupportedLanguages = async (): Promise<string[]> => {
    if (!(await companionEnabled())) return defaultSupportedLanguages;

    const config = await fetchExtensionConfig();
    const extra = config?.languages.map(({ code }) => code) ?? [];
    return [...new Set([...defaultSupportedLanguages, ...extra])];
};

export const primeLocalization = async (lang: string): Promise<void> => {
    try {
        if (defaultSupportedLanguages.includes(lang) || !(await companionEnabled())) return;

        const config = await fetchExtensionConfig();

        if (config === undefined) {
            return;
        }

        const langConfig =
            config.languages.find((c) => c.code === lang) ??
            (await fetchExtensionConfig(true))?.languages.find((c) => c.code === lang);

        if (langConfig === undefined) {
            return;
        }

        const versionKey = versionKeyForLang(lang);
        const result = await browser.storage.local.get(versionKey);
        const version = result ? (result[versionKey] as number | undefined) : undefined;

        if (version === undefined || version < langConfig.version) {
            await fetchAndCache(langConfig);
        }
    } catch (e) {
        console.error(e);
    }
};

const fetchAndCache = async ({ code, url, version }: LocalizationConfig): Promise<void> => {
    const asbplayerUrl = await settings.getSingle('streamingAppUrl');
    const effectiveUrl = url.startsWith('http://') || url.startsWith('https://') ? url : `${asbplayerUrl}/${url}`;
    try {
        const strings = await (await fetch(effectiveUrl)).json();

        if (typeof strings === 'object') {
            const versionKey = versionKeyForLang(code);
            const stringsKey = stringsKeyForLang(code);
            await browser.storage.local.set({ [stringsKey]: strings, [versionKey]: version });
        }
    } catch (e) {
        console.error(e);
    }
};

const bundledStringsForLang = async (lang: string): Promise<Localization | undefined> => {
    for (const defaultLang of defaultSupportedLanguages) {
        if (lang === defaultLang) {
            return {
                lang,
                strings: await (
                    await fetch(browser.runtime.getURL(`/asbplayer-locales/${lang}.json` as PublicPath))
                ).json(),
            };
        }
    }

    return undefined;
};

const cachedStringsForLang = async (lang: string): Promise<Localization | undefined> => {
    const stringsKey = stringsKeyForLang(lang);
    const result = await browser.storage.local.get(stringsKey);
    const strings = result ? result[stringsKey] : undefined;

    if (strings === undefined) {
        return undefined;
    }

    return { lang, strings };
};
