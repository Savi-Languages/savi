import { SpotifyPanel } from '@/savi/spotify/spotify-panel';
import { SpotifyMediaBridge } from '@/savi/spotify/spotify-media';
import { getCachedRoamingSettings } from '@/savi/cloud-settings';
import { SettingsProvider } from '@/lib/settings';
import { ExtensionSettingsStorage } from '@/services/extension-settings-storage';
import { mutedSites, resetMutedSitesMemo } from '@/savi/muted-sites';
export default defineContentScript({
    matches: ['https://open.spotify.com/*'],
    runAt: 'document_idle',
    main(ctx) {
        const media = new SpotifyMediaBridge(window);
        media.start();
        const settings = new SettingsProvider(new ExtensionSettingsStorage());
        const panel = new SpotifyPanel({
            media: media.media,
            send: (message) => browser.runtime.sendMessage({ sender: 'savi-video', message }),
            settings: async () => {
                resetMutedSitesMemo();
                const roaming = await getCachedRoamingSettings();
                return {
                    lang: roaming.targetLanguage,
                    nativeLanguage: roaming.nativeLanguage,
                    translate: await settings.getSingle('saviSpotifyTranslations'),
                    enabled: await settings.getSingle('saviEncounterRecording'),
                    pauseOnHoverMode: await settings.getSingle('pauseOnHoverMode'),
                    autoCapture:
                        (await settings.getSingle('saviCaptureEnabled')) &&
                        (await settings.getSingle('saviAudioRecording')),
                    muted: (await mutedSites()).includes(location.hostname),
                };
            },
        });
        panel.start();
        browser.storage.onChanged.addListener(panel.onSettingsChanged);
        const listener = (request: any) => {
            if (request.sender !== 'savi-extension-to-video') return;
            panel.captureEnded(request.message);
        };
        browser.runtime.onMessage.addListener(listener);
        ctx.onInvalidated(() => {
            browser.storage.onChanged.removeListener(panel.onSettingsChanged);
            browser.runtime.onMessage.removeListener(listener);
            panel.stop();
            media.stop();
        });
    },
});
