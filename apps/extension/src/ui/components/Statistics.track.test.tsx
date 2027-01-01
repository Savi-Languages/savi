import { act } from 'react';
import { createRoot } from 'react-dom/client';
import Statistics, { type StatisticsProps } from './Statistics';

jest.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (key: string, args?: { trackNumber: number }) =>
            key === 'settings.subtitleTrackChoice' ? 'Track ' + args?.trackNumber : key,
    }),
}));
jest.mock('@/savi/watch-review/PersonalStats', () => {
    return function PersonalStats() {
        return <button>Personal stats</button>;
    };
});
jest.mock('@/lib/settings', () => ({ dictionaryTrackEnabled: () => true }));
jest.mock('@/lib/dictionary-statistics', () => ({
    processDictionaryStatisticsSnapshot: (value?: { snapshots: unknown[] }) => value?.snapshots ?? [],
}));
jest.mock('./StatisticsSentenceDetailsDialog', () => () => null);
jest.mock('./statistics/TrackSnapshot', () => ({
    TrackSnapshot: ({ trackSnapshot }: { trackSnapshot: { track: number } }) => <output>{trackSnapshot.track}</output>,
}));

async function panel() {
    const globals = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
    const previous = globals.IS_REACT_ACT_ENVIRONMENT;
    globals.IS_REACT_ACT_ENVIRONMENT = true;
    const host = document.createElement('div');
    const root = createRoot(host);
    let publish!: (data: unknown) => void;
    const provider = {
        onStatisticsSnapshot: (fn: typeof publish) => {
            publish = fn;
            return jest.fn();
        },
        onRequestStatisticsGeneration: () => jest.fn(),
        requestStatisticsSnapshot: jest.fn(),
        requestStatisticsSeek: jest.fn(),
        requestStatisticsMineSentences: jest.fn(),
    };
    const props = {
        dictionaryProvider: provider,
        settings: { dictionaryTracks: [{}] },
        hasSubtitles: true,
        onOpenOverlay: jest.fn(),
        onViewAnnotationSettings: jest.fn(),
    } as unknown as StatisticsProps;
    const show = async (tracks: number[], mediaId = 'episode') => {
        await act(async () => root.render(<Statistics {...props} mediaId={mediaId} />));
        const snapshots = tracks.map((track) => ({ track, progress: { current: 1, total: 1 } }));
        await act(async () => publish({ mediaId, snapshots }));
    };
    return {
        show,
        buttons: () =>
            Array.from(host.querySelectorAll('button')).filter((button) => button.textContent?.startsWith('Track')),
        track: () => host.querySelector('output')?.textContent,
        personal: () => host.textContent?.includes('Personal stats'),
        close: async () => {
            await act(async () => root.unmount());
            globals.IS_REACT_ACT_ENVIRONMENT = previous;
            expect(provider.requestStatisticsSeek).not.toHaveBeenCalled();
            expect(provider.requestStatisticsMineSentences).not.toHaveBeenCalled();
        },
    };
}

it('switches consecutive tracks without seeking and resets on a new video', async () => {
    const view = await panel();
    try {
        await view.show([0, 1]);
        expect(view.personal()).toBe(true);
        expect(view.buttons().map((b) => b.textContent)).toEqual(['Track 1', 'Track 2']);
        await act(async () => view.buttons()[1].click());
        expect(view.track()).toBe('1');
        await view.show([0, 1], 'next');
        expect(view.track()).toBe('0');
    } finally {
        await view.close();
    }
});

it('labels the enabled subtitle track even when the first dictionary is disabled', async () => {
    const view = await panel();
    try {
        await view.show([1]);
        expect(view.track()).toBe('1');
        expect(view.buttons().map((b) => b.textContent)).toEqual(['Track 2']);
    } finally {
        await view.close();
    }
});

it('retains a selected track across compact snapshots and falls back if it disappears', async () => {
    const view = await panel();
    try {
        await view.show([0, 2]);
        await act(async () => view.buttons()[1].click());
        expect(view.track()).toBe('2');
        await view.show([2]);
        expect(view.track()).toBe('2');
        await view.show([0, 1, 2]);
        expect(view.track()).toBe('2');
        await view.show([1]);
        expect(view.track()).toBe('1');
        await view.show([1, 2]);
        expect(view.track()).toBe('1');
        expect(view.buttons().map((b) => b.getAttribute('aria-pressed'))).toEqual(['true', 'false']);
    } finally {
        await view.close();
    }
});
