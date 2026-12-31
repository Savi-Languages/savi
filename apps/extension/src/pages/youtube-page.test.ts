/** @jest-environment-options {"url":"https://player.test/watch?v=fixture"} */
import type { VideoData } from '@/lib';
import { decodePoToken, fetchPlayerContextForPage } from '@/services/youtube';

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

const stale = { ...audio, url: audio.url + '&v=previous' };
const fresh = { ...manual, url: manual.url + '&v=fixture' };
const mixed = [stale, fresh, { ...manual, languageCode: 'fr', displayName: 'French' }];

function expectCurrentTracks() {
    expect(responses).toHaveLength(1);
    const { subtitles, spokenLanguage, error } = responses[0];
    expect(error).toBe('');
    expect(subtitles?.map((t) => t.language)).toEqual(['ja', 'en_from_ja', 'fr', 'en_from_fr']);
    expect(subtitles?.some((t) => String(t.url).includes('previous'))).toBe(false);
    expect(spokenLanguage).toBeUndefined();
}

test('a current player can still contain captions from the preceding video', async () => {
    tracks = mixed;
    request('mixed');
    await jest.advanceTimersByTimeAsync(0);
    expectCurrentTracks();
});

test('a stale caption cannot make an uninitialized player ready', async () => {
    tracks = [stale, { ...manual, url: '/captions?v=fixture' }];
    request('pending');
    await jest.advanceTimersByTimeAsync(0);
    expect(responses[0].subtitles).toEqual([]);
    expect(responses[0].spokenLanguage).toBeUndefined();
});

test.each(['android', 'context', 'stale android'])('filters mixed captions from the %s fallback', async (source) => {
    tracks = [];
    const payload = {
        videoDetails: { videoId: 'fixture', title: 'Synthetic' },
        captions: { playerCaptionsTracklistRenderer: { captionTracks: mixed } },
    };
    const previousConfig = window.ytcfg;
    const android =
        source === 'android'
            ? payload
            : {
                  ...payload,
                  captions: { playerCaptionsTracklistRenderer: { captionTracks: [stale] } },
              };
    const fetchFixture = jest.fn(async () => ({ status: 200, json: async () => android }) as Response);
    try {
        if (source !== 'context') {
            window.ytcfg = { get: () => 'fixture' };
            globalThis.fetch = fetchFixture;
        }
        if (source !== 'android') {
            jest.mocked(decodePoToken).mockReturnValueOnce({ poToken: 'fixture', expires: new Date() });
            jest.mocked(fetchPlayerContextForPage).mockResolvedValueOnce(payload);
        }
        request(source);
        await jest.advanceTimersByTimeAsync(0);
        expect(fetchFixture).toHaveBeenCalledTimes(source === 'context' ? 0 : 1);
        expectCurrentTracks();
    } finally {
        window.ytcfg = previousConfig;
        globalThis.fetch = network;
    }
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
