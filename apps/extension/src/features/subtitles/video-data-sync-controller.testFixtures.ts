import VideoDataSyncController from './video-data-sync-controller';
import { getCachedRoamingSettings } from '@/savi/cloud-settings';
import { resetMutedEpisodesMemo } from '@/savi/watch-review/muted-episodes';

/** @jest-environment-options {"url":"https://www.netflix.com/watch/111?trackId=old"} */
// Integration test for the SV-8 savi auto-load glue inside VideoDataSyncController.
// The controller is heavily coupled to Binding/UiFrame/page delegates, so we mock
// those out and exercise the real `_trySaviAutoLoad` path end to end: it fetches
// the roaming target language (fresh from the background, cache as fallback),
// selects the matching detected track (Path A), fetches its subtitle bytes, and
// hands them to Binding.loadSubtitles — or, when no track matches, asks the
// background to fetch from OpenSubtitles (Path B) — and records the language for
// savi capture.

const fakeFrame = { hidden: true, clientIfLoaded: undefined };

jest.mock('@/services/binding', () => ({ __esModule: true, default: class {} }));
jest.mock('@/services/ui-frame', () => ({
    __esModule: true,
    default: class {},
    uiFrameForPage: () => fakeFrame,
}));
const fixture = { pageKey: 'netflix' } as {
    pageKey: string;
    loadSubtitles: jest.Mock;
    getSingle: jest.Mock;
    settingsSet: jest.Mock;
    sendMessage: jest.Mock;
    controller: any;
    roamingResponse: any;
    openSubtitlesResponse: any;
    applySaviLanguageGate: jest.Mock;
};
jest.mock('@/services/pages', () => ({
    currentPageDelegate: async () => ({
        isVideoPage: () => true,
        canAutoSync: () => false,
        config: { key: fixture.pageKey },
    }),
}));
jest.mock('@/services/localization-fetcher', () => ({ fetchLocalization: async () => ({}) }));
jest.mock('@/services/extension-global-state-provider', () => ({
    ExtensionGlobalStateProvider: class {
        async get() {
            return {};
        }
        async set() {}
    },
}));
jest.mock('@/services/tutorial', () => ({ isOnTutorialPage: () => false }));
jest.mock('@/pages/util', () => ({ extractExtension: (_u: string, e: string) => e }));
jest.mock('@/savi/cloud-settings', () => ({ getCachedRoamingSettings: jest.fn() }));

const roamingCacheMock = getCachedRoamingSettings as jest.Mock;

const track = (id: string, language: string, label: string) => ({
    id,
    language,
    label,
    url: `https://sub/${id}.vtt`,
    extension: 'nfimsc',
});

const makeController = () =>
    new VideoDataSyncController(
        {
            loadSubtitles: fixture.loadSubtitles,
            subtitleController: {},
            settings: { set: fixture.settingsSet },
            applySaviLanguageGate: fixture.applySaviLanguageGate,
        } as any,
        { getSingle: fixture.getSingle } as any
    );

const opensubtitlesCall = () =>
    fixture.sendMessage.mock.calls.find((c) => c[0]?.message?.command === 'savi-opensubtitles-fetch');

function setupAutoLoad() {
    beforeEach(() => {
        fixture.loadSubtitles = jest.fn().mockResolvedValue(true);
        fixture.getSingle = jest.fn().mockResolvedValue(true); // saviAutoLoadSubtitles
        fixture.settingsSet = jest.fn().mockResolvedValue(undefined);
        fixture.roamingResponse = { targetLanguage: 'es', nativeLanguage: '', openSubtitlesApiKey: '' };
        fixture.openSubtitlesResponse = { ok: false };
        fixture.sendMessage = jest.fn(async (cmd: any) => {
            const command = cmd?.message?.command;
            if (command === 'savi-roaming-settings') return fixture.roamingResponse;
            if (command === 'savi-opensubtitles-fetch') return fixture.openSubtitlesResponse;
            return undefined;
        });
        roamingCacheMock.mockReset();
        roamingCacheMock.mockResolvedValue({ targetLanguage: '', openSubtitlesApiKey: '' });
        fixture.applySaviLanguageGate = jest.fn();
        fixture.pageKey = 'netflix'; // per-test override; YouTube skips OpenSubtitles
        // The mute list keeps an in-process mirror; drop it so tests don't
        // inherit each other's storage view.
        resetMutedEpisodesMemo();
        // storage.local backs the muted-episode list the gate consults.
        (globalThis as any).browser = {
            runtime: { getURL: (p: string) => p, sendMessage: fixture.sendMessage },
            storage: { local: { get: async () => ({}), set: async () => {} } },
        };
        (globalThis as any).fetch = jest.fn().mockResolvedValue({
            ok: true,
            // "WEBVTT" bytes — jsdom's jest env has no global TextEncoder.
            arrayBuffer: async () => new Uint8Array([87, 69, 66, 86, 84, 84]).buffer,
        });
        fixture.controller = makeController();
    });
}

export { setupAutoLoad, fixture, track, opensubtitlesCall, roamingCacheMock, fakeFrame };
