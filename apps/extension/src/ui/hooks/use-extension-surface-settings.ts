import { useEffect, useState } from 'react';
import type { ExtensionMessage } from '@/player';
import {
    useChromeExtension,
    type AsbplayerComponent,
} from '@/player/hooks/use-chrome-extension';
import { DictionaryProvider } from '@/lib/dictionary-db';
import { SettingsProvider, type AsbplayerSettings } from '@/lib/settings';
import { ExtensionDictionaryStorage } from '@/services/extension-dictionary-storage';
import { ExtensionSettingsStorage } from '@/services/extension-settings-storage';

const dictionaryProvider = new DictionaryProvider(new ExtensionDictionaryStorage());
const settingsProvider = new SettingsProvider(new ExtensionSettingsStorage());

export const useExtensionSurfaceSettings = (component: AsbplayerComponent) => {
    const extension = useChromeExtension({ component });
    const [settings, setSettings] = useState<AsbplayerSettings>();

    useEffect(() => {
        settingsProvider.getAll().then(setSettings);
    }, []);

    useEffect(() => {
        return extension.subscribe((message: ExtensionMessage) => {
            if (message.data.command === 'settings-updated') {
                settingsProvider.getAll().then(setSettings);
            }
        });
    }, [extension]);

    return { dictionaryProvider, settingsProvider, settings, extension };
};
