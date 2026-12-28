import { fetchLocalization, fetchSupportedLanguages, primeLocalization } from './localization-fetcher';

const mockGet = jest.fn();
const mockConfig = jest.fn();
jest.mock('@project/common/settings', () => ({
    SettingsProvider: class {
        getSingle(key: string) {
            return mockGet(key);
        }
    },
    supportedLanguages: ['en', 'ja'],
    SubtitleListPreference: { app: 'app', noSubtitleList: 'noSubtitleList' },
}));
jest.mock('./extension-settings-storage', () => ({ ExtensionSettingsStorage: class {} }));
jest.mock('./extension-config', () => ({ fetchExtensionConfig: () => mockConfig() }));

beforeEach(() => {
    mockGet.mockReset().mockResolvedValue('noSubtitleList');
    mockConfig.mockReset().mockResolvedValue({ languages: [{ code: 'fr' }] });
});

test('default settings do not contact the companion service', async () => {
    const languages = await fetchSupportedLanguages();
    await primeLocalization('ja');
    await primeLocalization('fr');
    expect(mockConfig).not.toHaveBeenCalled();
    expect(languages).toEqual(['en', 'ja']);
});

test('the optional companion can add languages but cannot replace bundled ones', async () => {
    mockGet.mockResolvedValue('app');
    mockConfig.mockResolvedValue({ languages: [{ code: 'fr' }, { code: 'ja' }] });
    await primeLocalization('ja');
    expect(mockConfig).not.toHaveBeenCalled();
    expect(await fetchSupportedLanguages()).toEqual(['en', 'ja', 'fr']);
});

test('an unavailable companion leaves all bundled languages available', async () => {
    mockGet.mockResolvedValue('app');
    mockConfig.mockResolvedValue(undefined);
    expect(await fetchSupportedLanguages()).toEqual(['en', 'ja']);
});

test('previously cached translations remain readable offline', async () => {
    const get = jest.fn().mockResolvedValue({ 'locStrings-fr': { play: 'Lire' } });
    Object.assign(globalThis, { browser: { storage: { local: { get } } } });
    expect(await fetchLocalization('fr')).toEqual({ lang: 'fr', strings: { play: 'Lire' } });
});
