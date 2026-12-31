import { tok } from './hover-dict.testFixtures';
import { SaviHoverDictionary } from './hover-dict';

it('resumes the study panel through the guarded host playback path', () => {
    const video = document.createElement('video');
    video.play = jest.fn().mockResolvedValue(undefined);
    const resume = jest.fn();
    const dict = new (SaviHoverDictionary as any)(
        () => video,
        () => [],
        undefined,
        undefined,
        undefined,
        undefined,
        { pause: jest.fn(), play: resume }
    );
    dict._pausedForPanel = true;
    dict._panelPlayback = video;
    dict._panelEpisode = dict._episodeId();
    dict._onPanelClosed();
    expect(resume).toHaveBeenCalledTimes(1);
    expect(video.play).not.toHaveBeenCalled();
});

describe('SaviHoverDictionary tap panel — pauses through the binding, not the raw element', () => {
    // On Netflix the player owns the <video>: asbplayer's binding routes pause and
    // play through the page script, and gloss-hover's hold was handed that pair
    // for the same reason. The panel used to call video.pause()/play() directly.
    const entries = [{ kanji: ['改善'], readings: ['かいぜん'], senses: [{ pos: ['n'], glosses: ['improvement'] }] }];

    beforeEach(() => {
        (globalThis as any).browser = {
            runtime: {
                sendMessage: async (command: { message: { command: string } }) => {
                    switch (command.message.command) {
                        case 'savi-dict':
                            return { entries, kanji: [] };
                        case 'savi-segment-line':
                            return { ai: false, tokens: [] };
                        case 'savi-explain-word':
                            return { explanation: null };
                        case 'savi-kanji':
                            return { kanji: [] };
                        default:
                            throw new Error(`unexpected ${command.message.command}`);
                    }
                },
            },
        };
    });

    afterEach(() => {
        delete (globalThis as any).browser;
    });

    it('separates different readings and occurrences of the same word', async () => {
        const send = jest.fn(async (cmd: any) => ({ explanation: cmd.message.reading }));
        (globalThis as any).browser.runtime.sendMessage = send;
        const dict = new (SaviHoverDictionary as any)(
            () => undefined,
            () => []
        );
        await dict._explainWord('明日も明日も明日', '明日', 'あした', 0);
        const next = await dict._explainWord('明日も明日も明日', '明日', 'あす', 3);
        expect(next.explanation).toBe('あす');
        await dict._explainWord('明日も明日も明日', '明日', 'あす', 6);
        await dict._explainWord('明日も明日も明日', '明日', 'あす', 6);
        expect(send).toHaveBeenCalledTimes(3);
        expect(send.mock.calls.map(([c]) => c.message.offsetUtf16)).toEqual([0, 3, 6]);
        await dict._explainWord('明日も明日も明日', '明日', 'あした', 6);
        expect(send).toHaveBeenCalledTimes(4);
    });

    it('keeps repeated cues tied to the dialogue around playback', async () => {
        const subtitles = ['朝', '明日', '昼', '夜', '明日', '終わり'].map((text, i) => ({
            text,
            track: 0,
            start: i * 1000,
            end: (i + 1) * 1000,
        }));
        const video = document.createElement('video');
        const dict = new SaviHoverDictionary(
            () => video,
            () => subtitles as any
        ) as any;
        const send = jest.fn(async (c: any) => ({ explanation: c.message.nextLines[0] }));
        (globalThis as any).browser.runtime.sendMessage = send;
        video.currentTime = 1.5;
        expect((await dict._explainWord('明日', '明日', 'あす', 0)).explanation).toBe('昼');
        video.currentTime = 4.5;
        expect((await dict._explainWord('明日', '明日', 'あす', 0)).explanation).toBe('終わり');
        expect(send).toHaveBeenCalledTimes(2);
        expect(send.mock.calls[1][0].message.prevLines).toEqual(['昼', '夜']);
    });

    // A stand-in that actually flips `paused`: the panel resumes only a video
    // it paused, which is still paused, and it checks the element to know.
    const fakeVideo = (paused = false) => {
        const video = {
            paused,
            pause: jest.fn(() => {
                video.paused = true;
            }),
            play: jest.fn(async () => {
                video.paused = false;
            }),
        };
        return video as unknown as HTMLMediaElement;
    };
    const span = { token: tok('改善', '改善'), start: 0, end: 2 };
    const settle = () => new Promise((r) => setTimeout(r, 0)); // let the panel's AI sections land
    const openPanel = async (dict: SaviHoverDictionary) => {
        await (dict as any)._openWordDetail('改善を', span);
        await settle();
    };

    it('looks up the lemma but explains the spoken form after an emoji', async () => {
        const dict = new SaviHoverDictionary() as any;
        const lookup = jest.spyOn(dict, '_lookupDict');
        const explain = jest.spyOn(dict, '_explainWord');
        const panel = dict._ensureWordPanel();
        try {
            const token = { text: '来た', lemma: '来る', reading: 'キタ' };
            await dict._openWordDetail('😀来た', { token, start: 2, end: 4 });
            await settle();
            expect(lookup).toHaveBeenCalledWith('来る');
            expect(explain).toHaveBeenCalledWith('😀来た', '来た', 'キタ', 2, { prevLines: [], nextLines: [] });
            expect(document.querySelector('.savi-word-panel')?.textContent).toContain('来た（キタ）');
        } finally {
            panel.destroy();
            dict.stop();
        }
    });

    it('keeps the tapped dialogue while a dictionary request is pending', async () => {
        const video = document.createElement('video');
        const cues = ['朝', '明日', '昼', '夜', '明日', '終わり'].map((text, i) => ({
            text,
            track: 0,
            start: i * 1000,
            end: (i + 1) * 1000,
        }));
        const dict = new SaviHoverDictionary(
            () => video,
            () => cues as any
        ) as any;
        const send = jest.spyOn((globalThis as any).browser.runtime, 'sendMessage');
        let finish!: (result: unknown) => void;
        jest.spyOn(dict, '_lookupDict').mockReturnValueOnce(
            new Promise((resolve) => {
                finish = resolve;
            })
        );
        const panel = dict._ensureWordPanel();
        try {
            video.currentTime = 1.2;
            const request = dict._openWordDetail('明日', { token: tok('明日'), start: 0, end: 2 });
            video.currentTime = 4.5;
            finish({ entries, kanji: [] });
            await request;
            await settle();
            const messages = send.mock.calls
                .map(([c]: any[]) => c.message)
                .filter((m) => ['savi-segment-line', 'savi-explain-word'].includes(m.command));
            expect(messages).toHaveLength(2);
            for (const m of messages) expect(m.prevLines).toEqual(['朝']);
        } finally {
            panel.destroy();
            dict.stop();
        }
    });

    it.each(['seeking', 'play', 'emptied', 'replacement'])(
        'does not pause or study a stale word after %s during dictionary lookup',
        async (event) => {
            let media = document.createElement('video');
            Object.defineProperty(media, 'paused', { value: false });
            const playback = { pause: jest.fn(), play: jest.fn() };
            const dict = new SaviHoverDictionary(
                () => media,
                () => [],
                undefined,
                undefined,
                undefined,
                undefined,
                playback
            ) as any;
            let finish!: (value: unknown) => void;
            jest.spyOn(dict, '_lookupDict').mockReturnValueOnce(
                new Promise((resolve) => {
                    finish = resolve;
                })
            );
            const panel = dict._ensureWordPanel();
            const show = jest.spyOn(panel, 'show');
            const reveal = jest.spyOn(dict, '_noteReveal');
            try {
                const request = dict._openWordDetail('改善を', span);
                expect(dict.studyOpen).toBe(true);
                if (event === 'replacement') {
                    media = document.createElement('video');
                    Object.defineProperty(media, 'paused', { value: false });
                } else media.dispatchEvent(new Event(event));
                finish({ entries, kanji: [] });
                await request;
                await settle();
                expect(playback.pause).not.toHaveBeenCalled();
                expect(playback.play).not.toHaveBeenCalled();
                expect(show).not.toHaveBeenCalled();
                expect(reveal).not.toHaveBeenCalled();
                expect(dict.studyOpen).toBe(false);
            } finally {
                panel.destroy();
                dict.stop();
            }
        }
    );

    it('releases a pending tap immediately on seek and ignores a late tokenizer failure', async () => {
        const video = document.createElement('video');
        const dict = new SaviHoverDictionary(() => video) as any;
        let reject!: (cause: Error) => void;
        jest.spyOn(dict, '_tokenize').mockReturnValueOnce(
            new Promise((_, fail) => {
                reject = fail;
            })
        );
        const toast = jest.spyOn(dict, '_toast').mockImplementation(() => {});
        try {
            const request = dict._openWordDetailAt(document.createElement('span'), '改善を', 0, 0);
            expect(dict.studyOpen).toBe(true);
            video.dispatchEvent(new Event('seeking'));
            const pending = dict.studyOpen;
            reject(new Error('offline'));
            await request;
            expect(pending).toBe(false);
            expect(toast).not.toHaveBeenCalled();
            await openPanel(dict);
            expect(dict.panelOpen).toBe(true);
        } finally {
            dict._wordPanel?.destroy();
            dict.stop();
        }
    });

    it('keeps a newer tap pending when the old lookup finishes after a seek', async () => {
        const media = document.createElement('video');
        const dict = new SaviHoverDictionary(() => media) as any;
        const replies: ((value: unknown) => void)[] = [];
        jest.spyOn(dict, '_lookupDict').mockImplementation(() => new Promise((resolve) => replies.push(resolve)));
        const panel = dict._ensureWordPanel();
        const show = jest.spyOn(panel, 'show');
        try {
            const old = dict._openWordDetail('改善を', span);
            media.dispatchEvent(new Event('seeking'));
            const fresh = dict._openWordDetail('雨', { token: tok('雨'), start: 0, end: 1 });
            replies[0]({ entries, kanji: [] });
            await old;
            expect(dict.studyOpen).toBe(true);
            expect(show).not.toHaveBeenCalled();
            media.dispatchEvent(new Event('timeupdate'));
            replies[1]({ entries, kanji: [] });
            await fresh;
            await settle();
            expect(show.mock.calls.map(([input]: any[]) => input.term)).toEqual(['雨']);
        } finally {
            panel.destroy();
            dict.stop();
        }
    });

    it('ignores an earlier dictionary response after a second tap in the same video', async () => {
        const video = fakeVideo(true);
        const dict = new SaviHoverDictionary(() => video) as any;
        let finish!: (result: unknown) => void;
        const pending = new Promise((resolve) => {
            finish = resolve;
        });
        jest.spyOn(dict, '_lookupDict').mockReturnValueOnce(pending);
        const panel = dict._ensureWordPanel();
        const show = jest.spyOn(panel, 'show');
        try {
            const first = dict._openWordDetail('改善を', span);
            await dict._openWordDetail('雨', { token: tok('雨', '雨'), start: 0, end: 1 });
            finish({ entries, kanji: [] });
            await first;
            await settle();
            expect(show.mock.calls.map(([input]: any[]) => input.term)).toEqual(['雨']);
            expect(video.play).not.toHaveBeenCalled();
        } finally {
            panel.destroy();
            dict.stop();
        }
    });
    it('pauses and resumes through the binding when given its pair', async () => {
        const video = fakeVideo();
        // The binding's pair reaches the element by another road (the Netflix
        // page script), so it flips `paused` without touching video.pause/play.
        // The panel resumes only a video that is still paused, so a pair that
        // left `paused` alone would (rightly) never be asked to play.
        const playback = {
            pause: jest.fn(() => {
                (video as { paused: boolean }).paused = true;
            }),
            play: jest.fn(() => {
                (video as { paused: boolean }).paused = false;
            }),
        };
        const dict = new SaviHoverDictionary(
            () => video,
            () => [],
            undefined,
            undefined,
            undefined,
            undefined,
            playback
        );
        await openPanel(dict);
        expect(playback.pause).toHaveBeenCalledTimes(1);
        expect(video.pause).not.toHaveBeenCalled();
        (dict as any)._onPanelClosed();
        expect(playback.play).toHaveBeenCalledTimes(1);
        expect(video.play).not.toHaveBeenCalled();
        dict.stop();
    });

    it('does not resume a video it did not pause', async () => {
        const video = fakeVideo(true);
        const playback = { pause: jest.fn(), play: jest.fn() };
        const dict = new SaviHoverDictionary(
            () => video,
            () => [],
            undefined,
            undefined,
            undefined,
            undefined,
            playback
        );
        await openPanel(dict);
        expect(playback.pause).not.toHaveBeenCalled();
        (dict as any)._onPanelClosed();
        expect(playback.play).not.toHaveBeenCalled();
        dict.stop();
    });

    it('does not claim an asynchronous hover pause still awaiting the platform acknowledgement', async () => {
        const video = fakeVideo();
        const playback = { pause: jest.fn(), play: jest.fn(), pauseAlreadyOwned: () => true };
        const dict = new SaviHoverDictionary(
            () => video,
            () => [],
            undefined,
            undefined,
            undefined,
            undefined,
            playback
        );
        await openPanel(dict);
        expect(playback.pause).not.toHaveBeenCalled();
        (video as { paused: boolean }).paused = true;
        (dict as any)._onPanelClosed();
        expect(playback.play).not.toHaveBeenCalled();
        dict.stop();
    });

    it.each(['play', 'seeking', 'emptied'])('does not override a later manual pause after %s', async (event) => {
        const video = document.createElement('video');
        let paused = false;
        Object.defineProperty(video, 'paused', { get: () => paused });
        video.currentTime = 1.75;
        const playback = {
            pause: jest.fn(() => {
                paused = true;
            }),
            play: jest.fn(),
        };
        const dict = new SaviHoverDictionary(
            () => video,
            () => [],
            undefined,
            undefined,
            undefined,
            undefined,
            playback
        );
        await openPanel(dict);
        if (event === 'play') paused = false;
        video.dispatchEvent(new Event(event));
        paused = true;
        video.dispatchEvent(new Event('pause'));
        (dict as any)._onPanelClosed();
        expect(playback.play).not.toHaveBeenCalled();
        expect(video.currentTime).toBe(1.75);
        dict.stop();
    });
    it('discards a late explanation after the open word changes', async () => {
        const video = fakeVideo(true);
        const dict = new SaviHoverDictionary(() => video) as any;
        let finish!: (value: unknown) => void;
        const pending = new Promise((resolve) => {
            finish = resolve;
        });
        jest.spyOn(dict, '_explainWord')
            .mockReturnValueOnce(pending)
            .mockResolvedValueOnce({ explanation: 'New word' });
        const panel = dict._ensureWordPanel();
        const update = jest.spyOn(panel, 'setExplanation');
        try {
            await dict._openWordDetail('改善を', span);
            await dict._openWordDetail('雨', { token: tok('雨', '雨'), start: 0, end: 1 });
            finish({ explanation: 'Old word' });
            await settle();
            expect(update.mock.calls.map(([text]: any[]) => text)).toEqual(['New word']);
        } finally {
            panel.destroy();
            dict.stop();
        }
    });
    it('falls back to the raw element without the pair', async () => {
        const video = fakeVideo();
        const dict = new SaviHoverDictionary(() => video);
        await openPanel(dict);
        expect(video.pause).toHaveBeenCalledTimes(1);
        (dict as any)._onPanelClosed();
        expect(video.play).toHaveBeenCalledTimes(1);
        dict.stop();
    });
});

it('handles a tokenizer outage during a word tap without an unhandled rejection', async () => {
    const { subtitleTokens } = await import('../token-cache');
    const tokenize = jest.spyOn(subtitleTokens, 'get').mockRejectedValue(new Error('offline'));
    const dict = new SaviHoverDictionary() as any;
    const toast = jest.spyOn(dict, '_toast').mockImplementation(() => {});
    try {
        await expect(dict._openWordDetailAt(document.createElement('span'), '猫', 1, 1)).resolves.toBeUndefined();
        expect(toast).toHaveBeenCalled();
    } finally {
        tokenize.mockRestore();
        dict.stop();
    }
});
