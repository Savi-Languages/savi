jest.mock('./i18n', () => ({ i18nInit: jest.fn() }));
jest.mock('./pages', () => ({ currentPageDelegate: jest.fn() }));
jest.mock('./build-flags', () => ({ isFirefoxBuild: false }));
jest.mock('../savi/account', () => ({ daemonCredentials: jest.fn() }));
jest.mock('@project/common/subtitle-reader', () => ({ SubtitleReader: jest.fn() }));

(globalThis as any).browser = {
    storage: { local: { get: jest.fn(), set: jest.fn() } },
    runtime: { getURL: (path: string) => path, sendMessage: jest.fn() },
};

import Binding from './binding';
import { SubtitleListPreference } from '@project/common/settings';
import { SubtitleReader } from '@project/common/subtitle-reader';

const makeBinding = (streamingSubtitleListPreference: SubtitleListPreference) => {
    const binding = Object.create(Binding.prototype) as any;
    Object.assign(binding, {
        settings: { get: jest.fn().mockResolvedValue({ streamingSubtitleListPreference }) },
        _subtitleLanguageContext: { begin: jest.fn() },
        _updateSubtitles: jest.fn(),
    });
    return binding;
};

beforeEach(() => {
    jest.clearAllMocks();
});

it('discards parsed subtitles if the source changed during local parsing', async () => {
    const binding = makeBinding(SubtitleListPreference.noSubtitleList);
    let current = true;
    const parse = jest.fn(async () => {
        current = false;
        return [];
    });
    (SubtitleReader as jest.Mock).mockImplementation(() => ({ subtitles: parse }));

    const files = [new File([], 'old.srt')];
    expect(await binding.loadSubtitles(files, false, undefined, 'es', () => current)).toBe(false);
    expect(parse).toHaveBeenCalledWith(files, false);
    expect(binding._updateSubtitles).not.toHaveBeenCalled();
    expect(binding._subtitleLanguageContext.begin).not.toHaveBeenCalled();
    expect(browser.runtime.sendMessage).not.toHaveBeenCalled();
});

it('discards an app sync if the source changed while serializing its files', async () => {
    const binding = makeBinding(SubtitleListPreference.app);
    let current = true;
    const file = Object.assign(new File([], 'old.srt'), {
        arrayBuffer: jest.fn(async () => {
            current = false;
            return new ArrayBuffer(0);
        }),
    });

    expect(await binding.loadSubtitles([file], false, undefined, 'es', () => current)).toBe(false);
    expect(file.arrayBuffer).toHaveBeenCalledTimes(1);
    expect(binding._subtitleLanguageContext.begin).not.toHaveBeenCalled();
    expect(browser.runtime.sendMessage).not.toHaveBeenCalled();
});
