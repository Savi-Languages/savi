/** @jest-environment-options {"url":"https://player.test/watch?v=fixture"} */
import type { VideoData } from '@/lib';

let runScript: () => void;
(globalThis as any).defineUnlistedScript = (run: () => void) => {
    runScript = run;
};
jest.mock('@/services/youtube', () => ({
    decodePoToken: jest.fn(() => undefined),
    fetchPlayerContextForPage: jest.fn(),
}));
jest.mock('@/pages/util', () => ({
    ...jest.requireActual('@/pages/util'),
    poll: jest.fn(async (check: () => boolean) => check()),
}));
import '../entrypoints/youtube-page';

const audio = {
    languageCode: 'ja',
    displayName: 'Japanese',
    kind: 'asr',
    url: 'https://player.test/captions?kind=asr&pot=fixture',
};
const manual = {
    languageCode: 'ja',
    displayName: 'Japanese',
    vssId: '.ja',
    url: 'https://player.test/captions?pot=fixture',
};
let tracks: unknown[];
const current = jest.fn(() => ({ video_id: 'fixture', title: 'Synthetic' }));
const network = jest.fn(async () => {
    throw new Error('Only synthetic player data is available');
});
const initialFetch = globalThis.fetch;
const responses: VideoData[] = [];
const onResponse = (e: Event) => responses.push((e as CustomEvent<VideoData>).detail);
const request = (requestId: string) =>
    document.dispatchEvent(
        new CustomEvent('asbplayer-get-synced-data', {
            detail: { requestId, targetTranslationLanguageCodes: ['en', 'EN'] },
        })
    );

beforeAll(() => {
    jest.useFakeTimers();
    globalThis.fetch = network;
    const player = document.createElement('div');
    player.id = 'movie_player';
    document.body.appendChild(
        Object.assign(player, {
            getVideoData: current,
            getAudioTrack: () => ({ captionTracks: tracks }),
        })
    );
    document.addEventListener('asbplayer-synced-data', onResponse);
    runScript();
});

afterAll(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
    document.removeEventListener('asbplayer-synced-data', onResponse);
    document.getElementById('movie_player')?.remove();
    globalThis.fetch = initialFetch;
});

beforeEach(() => {
    responses.length = 0;
    tracks = [manual, audio];
});

afterEach(() => {
    expect(network).not.toHaveBeenCalled();
});

test('separates the spoken language from the chosen captions and generated translations', async () => {
    request('first');
    await jest.advanceTimersByTimeAsync(0);
    expect(responses).toHaveLength(1);
    expect(responses[0].requestId).toBe('first');
    const list = responses[0].subtitles!;
    expect(list.map((t) => t.captionSource)).toEqual(['creator', 'creator', 'automatic', 'automatic']);
    expect(list[1].translationOf).toBe(list[0].id);
    expect(list[3].translationOf).toBe(list[2].id);
    expect(responses[0].spokenLanguage).toBe('ja');
});

test('publishes only the latest request and never infers speech from a manual or translated track', async () => {
    request('first');
    tracks = [manual];
    request('second');
    await jest.advanceTimersByTimeAsync(0);
    expect(responses.map((r) => r.requestId)).toEqual(['second']);
    expect(responses[0].spokenLanguage).toBeUndefined();
    expect(responses[0].subtitles?.map((t) => t.language)).toEqual(['ja', 'en_from_ja']);
});

test('a malformed entry cannot hide valid captions in the same player response', async () => {
    tracks = [null, { languageCode: 'ja' }, { ...manual, url: 'https://[' }, manual];
    request('partial');
    await jest.advanceTimersByTimeAsync(0);
    expect(responses[0].subtitles?.map((t) => t.language)).toEqual(['ja', 'en_from_ja']);
    expect(responses[0].error).toBe('');
});

test('discards a result after the player moves to another video', async () => {
    request('departed');
    history.replaceState(null, '', '/watch?v=other');
    try {
        await jest.advanceTimersByTimeAsync(0);
        expect(responses).toHaveLength(0);
    } finally {
        history.replaceState(null, '', '/watch?v=fixture');
    }
});
