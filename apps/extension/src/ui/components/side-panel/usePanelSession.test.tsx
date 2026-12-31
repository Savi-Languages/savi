import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { VideoTabModel } from '@/lib';
import { usePanelSession } from './usePanelSession';
import type { Props } from './connections';

let mockTabId = 7;
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
jest.mock('../../hooks/use-current-tab-id', () => ({ useCurrentTabId: () => mockTabId }));
jest.mock('../../hooks/use-side-panel-requested-location', () => ({ useSidePanelRequestedLocation: () => ({}) }));
jest.mock('@/player/hooks/use-app-key-binder', () => ({
    useAppKeyBinder: () => ({ bindToggleSidePanel: () => () => {} }),
}));
jest.mock('@/lib/subtitle-reader', () => ({ SubtitleReader: class {} }));
jest.mock('@/player', () => ({ PlaybackPreferences: class {} }));
jest.mock('@/lib/util', () => ({ timeDurationDisplay: (ms: number) => ms + 'ms' }));
jest.mock('@/services/pgs-parser-worker-factory', () => ({}));

const video = (src = 'first', syncedTimestamp = 10, id = 7): VideoTabModel => ({
    src,
    id,
    syncedTimestamp,
    subscribed: true,
    synced: true,
    loadedSubtitles: true,
});
const response = (text = 'test') => ({
    subtitles: [{ text, start: 300, end: 700 }],
    subtitleFileNames: [text + '.vtt'],
});

const openPanel = async () => {
    const callbacks = new Set<(tabs: VideoTabModel[]) => void>();
    const extension = {
        id: 'self',
        asbplayers: [] as { id: string; tabId: number; sidePanel: boolean; videoPlayer: boolean }[],
        subscribeTabs(cb: (tabs: VideoTabModel[]) => void) {
            callbacks.add(cb);
            return () => {
                callbacks.delete(cb);
            };
        },
        subscribe: () => () => {},
        startHeartbeat: jest.fn(),
    };
    const sendMessage = jest.fn();
    const set = jest.fn().mockResolvedValue(undefined);
    Object.assign(globalThis, {
        IS_REACT_ACT_ENVIRONMENT: true,
        browser: {
            tabs: { sendMessage },
            runtime: { connect: jest.fn() },
            storage: { local: { set } },
        },
    });
    const root = createRoot(document.createElement('div'));
    let state!: ReturnType<typeof usePanelSession>;
    const props = { extension, settings: {} } as unknown as Props;
    const Probe = () => {
        state = usePanelSession(props);
        return null;
    };
    const render = async (id: number) => {
        mockTabId = id;
        await act(async () => root.render(<Probe />));
    };
    await render(7);
    return {
        get state() {
            return state;
        },
        sendMessage,
        extension,
        set,
        render,
        notify: async (...tabs: VideoTabModel[]) => {
            await act(async () => {
                for (const cb of [...callbacks]) cb(tabs);
            });
        },
        close: async () => {
            await act(async () => root.unmount());
        },
    };
};

test('opening the study panel in the active tab does not mistake itself for the companion', async () => {
    const panel = await openPanel();
    try {
        const current = { id: 'self', tabId: 7, sidePanel: true, videoPlayer: false };
        panel.extension.asbplayers = [current, { ...current, id: 'another-panel' }];
        await panel.notify();
        expect(panel.state.initializing).toBe(false);
        expect(panel.state.viewingAsbplayer).toBeUndefined();
        panel.extension.asbplayers = [
            { ...current, sidePanel: false },
            { ...current, id: 'companion', sidePanel: false },
        ];
        await panel.notify();
        expect(panel.state.viewingAsbplayer?.id).toBe('companion');
    } finally {
        await panel.close();
    }
});

test('opens the most recently synced track, with no playback command or duplicate request', async () => {
    const panel = await openPanel();
    try {
        panel.sendMessage.mockResolvedValue(response());
        await panel.notify(video('other', 99, 8), video('chosen', 12), video('old', 9));
        await panel.notify(video('chosen', 12));
        expect(panel.state.subtitles?.[0]).toMatchObject({ text: 'test', index: 0, displayTime: '300ms' });
        expect(panel.state.subtitleFileNames).toEqual(['test.vtt']);
        expect(panel.sendMessage.mock.calls).toEqual([
            [
                7,
                {
                    sender: 'asbplayer-extension-to-video',
                    message: { command: 'request-subtitles' },
                    src: 'chosen',
                },
            ],
        ]);
        expect(panel.set).not.toHaveBeenCalled();
    } finally {
        await panel.close();
    }
});

test.each(['rejected', 'missing', 'malformed', 'invalid cue', 'invalid filename'])(
    'recovers without retrying on every heartbeat (%s)',
    async (kind) => {
        const panel = await openPanel();
        try {
            if (kind === 'rejected') panel.sendMessage.mockRejectedValueOnce(Error('file:///private/sub.vtt'));
            else if (kind === 'invalid cue')
                panel.sendMessage.mockResolvedValueOnce({
                    ...response(),
                    subtitles: [{ text: {}, start: NaN, end: 120 }],
                });
            else if (kind === 'invalid filename')
                panel.sendMessage.mockResolvedValueOnce({ ...response(), subtitleFileNames: [{}] });
            else panel.sendMessage.mockResolvedValueOnce(kind === 'missing' ? undefined : { subtitles: { length: 1 } });
            await panel.notify(video());
            expect(panel.state.initializing).toBe(false);
            expect(panel.state.subtitleRefreshFailed).toBe(true);
            expect(panel.state.subtitles).toBeUndefined();
            expect(panel.set.mock.calls).toEqual([[{ 'soak.problem.subtitles': expect.any(Number) }]]);
            await panel.notify(video());
            expect(panel.sendMessage).toHaveBeenCalledTimes(1);
            panel.sendMessage.mockResolvedValueOnce(response('recovered'));
            await act(async () => panel.state.retrySubtitles());
            expect(panel.state.subtitleRefreshFailed).toBe(false);
            expect(panel.state.subtitleFileNames).toEqual(['recovered.vtt']);
            expect(panel.sendMessage.mock.calls[1]).toEqual(panel.sendMessage.mock.calls[0]);
            expect(panel.sendMessage).toHaveBeenCalledTimes(2);
        } finally {
            await panel.close();
        }
    }
);

test.each(['tab', 'source', 'selection', 'disappeared'])(
    'ignores a late reply after the video changes (%s)',
    async (kind) => {
        const panel = await openPanel();
        try {
            let finish!: (value: unknown) => void;
            panel.sendMessage
                .mockReturnValueOnce(
                    new Promise((resolve) => {
                        finish = resolve;
                    })
                )
                .mockResolvedValue(response('new'));
            await panel.notify(video());
            if (kind === 'tab') await panel.render(8);
            if (kind === 'disappeared') await panel.notify();
            else
                await panel.notify(
                    video(kind === 'source' ? 'other' : 'first', kind === 'selection' ? 12 : 10, kind === 'tab' ? 8 : 7)
                );
            await act(async () => finish(response('stale')));
            expect(panel.state.subtitleFileNames).toEqual(kind === 'disappeared' ? undefined : ['new.vtt']);
            await panel.notify();
            expect(panel.state.subtitles).toBeUndefined();
            expect(panel.state.subtitleFileNames).toBeUndefined();
            expect(panel.set).not.toHaveBeenCalled();
        } finally {
            await panel.close();
        }
    }
);

test('a hung tab offers retry and ignores its late response, even after unmount', async () => {
    jest.useFakeTimers();
    const panel = await openPanel();
    let finish!: (value: unknown) => void;
    try {
        panel.sendMessage.mockReturnValueOnce(
            new Promise((resolve) => {
                finish = resolve;
            })
        );
        await panel.notify(video());
        await act(async () => {
            jest.advanceTimersByTime(10000);
        });
        expect(panel.state.initializing).toBe(false);
        expect(panel.state.subtitleRefreshFailed).toBe(true);
        panel.sendMessage.mockResolvedValue(response('retry'));
        await act(async () => panel.state.retrySubtitles());
        expect(panel.state.subtitleFileNames).toEqual(['retry.vtt']);
    } finally {
        await panel.close();
        jest.useRealTimers();
    }
    await act(async () => finish(response('late')));
    expect(panel.state.subtitleFileNames).toEqual(['retry.vtt']);
    expect(panel.set).toHaveBeenCalledTimes(1);
});

test('keeps hidden translations only for the same live track selection across tab changes', async () => {
    const panel = await openPanel();
    try {
        const first = video();
        const other = video('second', 10, 8);
        panel.sendMessage.mockResolvedValue(response());
        await panel.notify(first);
        await act(async () => panel.state.toggleSubtitleTrackInList(1));
        expect(panel.state.disabledSubtitleTracks).toEqual({ 1: true });
        await panel.render(8);
        await panel.notify(first);
        expect(panel.state.subtitles).toBeUndefined();
        expect(panel.state.disabledSubtitleTracks).toEqual({});
        await panel.notify(first, other);
        expect(panel.state.disabledSubtitleTracks).toEqual({});
        await panel.render(7);
        await panel.notify(first, other);
        expect(panel.state.disabledSubtitleTracks).toEqual({ 1: true });
        await panel.notify(video('first', 11));
        expect(panel.state.disabledSubtitleTracks).toEqual({});
        await act(async () => panel.state.toggleSubtitleTrackInList(0));
        await panel.notify();
        await panel.notify(video('first', 11));
        expect(panel.state.disabledSubtitleTracks).toEqual({});
        expect(panel.set).not.toHaveBeenCalled();
    } finally {
        await panel.close();
    }
});
