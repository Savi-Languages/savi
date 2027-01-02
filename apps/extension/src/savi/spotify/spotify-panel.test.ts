/** @jest-environment-options {"url":"https://open.spotify.com/"} */
import { autoFixture, settle, sent, send, id } from './spotify-panel.testFixtures';
import { SpotifyPanel } from './spotify-panel';

it.each([
    { suffix: '', deadline: 3.2 },
    { suffix: '\n\n00:00:03.070 --> 00:00:05.000\n次', deadline: 3.07 },
])('pads timed replay only up to $deadline seconds', async ({ suffix, deadline }) => {
    const f = await autoFixture({ autoCapture: false });
    f.media.play = jest.fn().mockResolvedValue(undefined);
    f.media.pause = jest.fn();
    f.root.querySelector('textarea')!.value = '00:00:01.000 --> 00:00:03.000\n最初' + suffix;
    const click = (text: string) =>
        Array.from(f.root.querySelectorAll('button'))
            .find((button) => button.textContent === text)!
            .click();
    click('Use this text');
    f.play();
    await f.advance(4);
    click('最初');
    await f.advance(1);
    click('Replay line');
    await settle();
    expect(f.media.currentTime).toBeCloseTo(0.65);
    document.querySelector('[data-testid="playback-position"]')!.textContent = '0:03';
    f.media.currentTime = deadline - 0.01;
    jest.advanceTimersByTime(250);
    await settle();
    expect(f.media.pause).not.toHaveBeenCalled();
    f.media.currentTime = deadline;
    jest.advanceTimersByTime(250);
    await settle();
    expect(f.media.pause).toHaveBeenCalledTimes(1);
    f.p.stop();
});

it('follows timed audio, scrolls the transcript on cue changes, and updates after seeks without saving interest', async () => {
    const f = await autoFixture({ autoCapture: false });
    f.root.querySelector('textarea')!.value =
        '00:00:00.000 --> 00:00:03.000\n最初\n\n00:00:03.000 --> 00:00:05.000\n次\n\n00:00:07.000 --> 00:00:09.000\n最後';
    Array.from(f.root.querySelectorAll('button'))
        .find((b) => b.textContent === 'Use this text')!
        .click();
    const list = f.root.querySelector<HTMLElement>('.lines')!;
    const lines = Array.from(list.querySelectorAll('button'));
    jest.spyOn(list, 'getBoundingClientRect').mockReturnValue({ top: 100 } as DOMRect);
    Object.defineProperties(list, { clientHeight: { value: 200 }, scrollHeight: { value: 1000 } });
    lines.forEach((b) => jest.spyOn(b, 'getBoundingClientRect').mockReturnValue({ top: 300, height: 40 } as DOMRect));
    const current = () => lines.find((b) => b.getAttribute('aria-pressed') === 'true')?.textContent;
    f.play();
    await f.advance(1);
    expect(current()).toBe('最初');
    expect(list.scrollTop).toBe(120);
    await f.advance(1);
    expect(list.scrollTop).toBe(120);
    await f.advance(6);
    expect(current()).toBe('次');
    f.media.currentTime = 7;
    await f.advance(1);
    expect(current()).toBe('最後');
    f.media.currentTime = 5;
    await f.advance(1);
    expect(current()).toBeUndefined();
    Object.defineProperty(f.media, 'paused', { value: true, writable: true });
    jest.advanceTimersByTime(250);
    lines[0].click();
    jest.advanceTimersByTime(2000);
    await settle();
    expect(current()).toBe('最初');
    f.media.currentTime = 3;
    document.querySelector('[data-testid="playback-position"]')!.textContent = '0:03';
    jest.advanceTimersByTime(250);
    await settle();
    expect(current()).toBe('次');
    expect(sent.some((m) => m.command === 'savi-save-watch-interest')).toBe(false);
    f.p.stop();
});
it('bookmarks untimed imported text without enabling replay and clears it on a track change', async () => {
    const p = new SpotifyPanel({ send, settings: async () => ({ lang: 'ja', enabled: true, muted: false }) });
    p.start();
    await settle();
    const root = document.querySelector('[data-savi-spotify]')!.shadowRoot!;
    const textarea = root.querySelector('textarea')!;
    textarea.value = 'これはテストです\n次の行です';
    Array.from(root.querySelectorAll('button'))
        .find((b) => b.textContent === 'Use this text')!
        .click();
    const line = root.querySelector<HTMLButtonElement>('.lines button')!;
    line.click();
    await settle();
    const save = Array.from(root.querySelectorAll('button')).find((b) => b.textContent === 'Save selected line')!;
    const replay = Array.from(root.querySelectorAll('button')).find((b) => b.textContent === 'Replay line')!;
    expect(save.disabled).toBe(false);
    jest.advanceTimersByTime(250);
    expect(replay.disabled).toBe(true);
    save.click();
    await settle();
    expect(sent.filter((m) => m.command === 'savi-save-watch-interest')).toEqual([
        {
            command: 'savi-save-watch-interest',
            account: 'synthetic',
            item: expect.objectContaining({
                episodeId: 'spotify:track:1234567890123456789012',
                kind: 'bookmark',
                lineText: 'これはテストです',
                textTiming: 'untimed',
                lineStartMs: 0,
                lineEndMs: 0,
            }),
        },
    ]);
    const link = document.querySelector('a')!;
    link.href = '/episode/abcdefghijklmnopqrstuv';
    jest.advanceTimersByTime(250);
    await settle();
    expect(root.querySelectorAll('.lines button')).toHaveLength(0);
    expect(textarea.value).toBe('');
    p.stop();
});
it.each(['timed', 'untimed'])(
    'requires 1.5s paused continuous interest for %s text and rejects an earlier resume',
    async (timing) => {
        const media = document.querySelector('audio')!;
        const p = new SpotifyPanel({ send, settings: async () => ({ lang: 'ja', enabled: true, muted: false }) });
        p.start();
        await settle();
        const root = document.querySelector('[data-savi-spotify]')!.shadowRoot!;
        root.querySelector('textarea')!.value =
            (timing === 'timed' ? '00:00:00.000 --> 00:01:00.000\n' : '') + '私のテスト';
        Array.from(root.querySelectorAll('button'))
            .find((b) => b.textContent === 'Use this text')!
            .click();
        root.querySelector<HTMLButtonElement>('.lines button')!.click();
        await settle();
        jest.advanceTimersByTime(1499);
        await settle();
        expect(sent.some((m) => m.command === 'savi-save-watch-interest')).toBe(false);
        Object.defineProperty(media, 'paused', { value: false, writable: true });
        jest.advanceTimersByTime(250);
        await settle();
        expect(sent.some((m) => m.command === 'savi-save-watch-interest')).toBe(false);
        Object.defineProperty(media, 'paused', { value: true, writable: true });
        jest.advanceTimersByTime(250);
        root.querySelector<HTMLButtonElement>('.lines button')!.click();
        jest.advanceTimersByTime(1500);
        await settle();
        const interests = sent.filter((m) => m.command === 'savi-save-watch-interest');
        expect(interests).toHaveLength(1);
        expect(interests[0].item).toMatchObject({
            kind: 'hover',
            textTiming: timing,
            lineStartMs: 0,
            lineEndMs: timing === 'timed' ? 60000 : 0,
        });
        p.stop();
    }
);
it('does not attach the browsed podcast transcript to a different playing episode', async () => {
    window.history.replaceState({}, '', '/episode/abcdefghijklmnopqrstuv');
    document.querySelector('a')!.href = `/episode/${id}`;
    document.body.insertAdjacentHTML(
        'beforeend',
        `<div id="transcript-panel" role="tabpanel">
      <button>0:00</button><span data-encore-id="text" dir="auto">こんにちは。</span><button>0:10</button></div>`
    );
    const f = await autoFixture({ native: true });
    f.play();
    await f.advance(12);
    expect(sent.some((m) => m.command === 'savi-start-capture')).toBe(false);
    f.p.stop();
});
