jest.mock('./i18n', () => ({ i18nInit: jest.fn() }));
jest.mock('./pages', () => ({ currentPageDelegate: jest.fn() }));
jest.mock('./build-flags', () => ({ isFirefoxBuild: false }));
jest.mock('@project/common/subtitle-reader', () => ({}));
jest.mock('../savi/account', () => ({ daemonCredentials: jest.fn() }));
(globalThis as any).browser = {
    storage: { local: { get: jest.fn(), set: jest.fn() } },
    runtime: { getURL: (path: string) => path },
};
import Binding from './binding';

it('does not restart subtitle clearance if a language verdict arrives after unbind', () => {
    const startClearance = jest.fn();
    const binding: Binding = Object.assign(Object.create(Binding.prototype), {
        subscribed: true,
        _saviLanguageActive: true,
        saviLanguageHush: { hide: jest.fn() },
        saviTargetController: { start: jest.fn() },
        saviWatchInterest: { start: jest.fn() },
        saviCaptureController: { bind: jest.fn() },
        saviHoverDictionary: { start: jest.fn() },
        syncImmersionGloss: jest.fn(),
        saviEncounterReporter: { start: jest.fn() },
        saviEngagementReporter: { start: jest.fn() },
        saviControlsClearance: { start: startClearance },
    });
    binding.applySaviLanguageGate({ active: true, reason: 'match', targetLanguage: 'fr' });
    expect(startClearance).toHaveBeenCalledTimes(1);

    binding.subscribed = false;
    binding.applySaviLanguageGate({ active: true, reason: 'match', targetLanguage: 'ja' });

    expect(startClearance).toHaveBeenCalledTimes(1);
});
