import SaviCommandHandler from './background-handler';
import { captureState, finishCapture, startCapture, postSubtitles, postPlaybackState } from './capture/daemon-client';

jest.mock('./watch-review/watch-interest-service', () => ({}));
jest.mock('./watch-review/target-service', () => ({}));
jest.mock('./account', () => ({}));
jest.mock('./cloud-client', () => ({}));
jest.mock('./persistent-cache', () => ({}));
jest.mock('@/services/capture-visible-tab', () => ({}));
jest.mock('@/features/subtitles/subtitle-sources', () => ({}));
jest.mock('./cloud-settings', () => ({}));
jest.mock('./muted-sites', () => ({}));
jest.mock('./capture/daemon-client', () => ({
    isDaemonResponseError: () => false,
    captureState: jest.fn(),
    finishCapture: jest.fn(),
    startCapture: jest.fn(),
    postSubtitles: jest.fn(),
    postPlaybackState: jest.fn(),
    browserHintFromUserAgent: () => 'edge',
}));
const capture = {} as { stored: any; retired: any; sequence: number | undefined; handler: any; send: jest.Mock };

const owner = { tab: { id: 7 }, frameId: 0, documentId: 'original' };
const message = { episodeId: 'episode-a', src: 'video', subtitles: 'test', subtitleFormat: 'srt' };
const oldSession = () => ({
    generation: 'original-generation',
    tabId: 7,
    frameId: 0,
    documentId: 'original',
    src: 'video',
    captureId: 'episode-a',
    episodeId: 'episode-a',
    seq: 0,
    audio: { state: 'disabled' },
});
beforeEach(() => {
    jest.clearAllMocks();
    Object.defineProperty(crypto, 'randomUUID', { configurable: true, value: jest.fn(() => 'new-generation') });
    capture.stored = oldSession();
    capture.retired = undefined;
    capture.sequence = undefined;
    capture.send = jest.fn().mockResolvedValue(undefined);
    (globalThis as any).browser = {
        tabs: { get: async () => ({ id: 7 }), query: async () => [{ id: 7 }], sendMessage: capture.send },
        storage: {
            local: {
                get: async () => ({ saviPlaybackSequence: capture.sequence }),
                set: async (v: any) => {
                    capture.sequence = v.saviPlaybackSequence;
                },
            },
            session: {
                get: async () => ({
                    saviCaptureSession: capture.stored,
                    saviCaptureRetirement: capture.retired,
                }),
                set: async (v: any) => {
                    if ('saviCaptureSession' in v) capture.stored = v.saviCaptureSession;
                    if ('saviCaptureRetirement' in v) capture.retired = v.saviCaptureRetirement;
                },
                remove: async () => {
                    capture.stored = undefined;
                },
            },
        },
    };
    (captureState as jest.Mock).mockResolvedValue(['episode-a']);
    (postPlaybackState as jest.Mock).mockReset().mockResolvedValue({ ok: true });
    (startCapture as jest.Mock).mockImplementation(async (_config, body) => ({
        captureId: body.episodeId,
        audio: { state: 'disabled' },
    }));
    (postSubtitles as jest.Mock).mockResolvedValue(undefined);
    (finishCapture as jest.Mock).mockResolvedValue({});
    capture.handler = new SaviCommandHandler({ get: async () => ({ saviAudioRecording: false }) } as any);
    capture.handler._daemonConfig = async () => ({ baseUrl: 'http://localhost:14074', token: 'test' });
});

export { capture, message, owner, oldSession };
