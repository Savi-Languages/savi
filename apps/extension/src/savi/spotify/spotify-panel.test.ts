/** @jest-environment-options {"url":"https://open.spotify.com/"} */
import { autoFixture, settle, sent, send, id } from './spotify-panel.testFixtures';
import { SpotifyPanel } from './spotify-panel';

async function translationFixture() {
    const settings = { lang: 'ja', enabled: true, muted: false, translate: true, nativeLanguage: 'fr' };
    let offline = false;
    const reads = jest.fn(async () => ({ ...settings }));
    const panel = new SpotifyPanel({
        settings: reads,
        send: async (message) => {
            if (offline && message.command === 'savi-watch-interest-config') throw Error('offline');
            if (message.command === 'savi-subtitle-translate') {
                sent.push(message);
                return { text: 'Bonjour' };
            }
            return send(message);
        },
    });
    panel.start();
    await settle();
    await settle();
    const host = document.querySelector<HTMLElement>('[data-savi-spotify]')!;
    const root = host.shadowRoot!;
    const attach = async (text: string) => {
        root.querySelector('textarea')!.value = '00:00:00.000 --> 00:00:30.000\n' + text;
        Array.from(root.querySelectorAll('button'))
            .find((b) => b.textContent === 'Use this text')!
            .click();
        await jest.advanceTimersByTimeAsync(500);
    };
    const translations = () => sent.filter((m) => m.command === 'savi-subtitle-translate');
    await attach('こんにちは');
    expect(translations()).toHaveLength(1);
    return {
        panel,
        settings,
        host,
        root,
        attach,
        reads,
        translations,
        disconnect: () => {
            offline = true;
        },
    };
}

it('uses the requested subtitle language for the supplied text list', async () => {
    const f = await translationFixture();
    try {
        expect(f.translations()[0].targetLang).toBe('fr');
        const translation = f.root.querySelector<HTMLElement>('.lines button span')!;
        expect(translation.textContent).toBe('Bonjour');
        expect(translation.lang).toBe('fr');
    } finally {
        f.panel.stop();
    }
});

it('applies a site mute even if refreshing the account fails', async () => {
    const f = await translationFixture();
    try {
        f.settings.translate = false;
        f.settings.muted = true;
        f.disconnect();
        jest.advanceTimersByTime(59500);
        await settle();
        await settle();
        await f.attach('別の行');
        expect(f.translations()).toHaveLength(1);
        expect(f.host.hidden).toBe(true);
        expect(f.root.querySelector('.lines button span')).toBeNull();
    } finally {
        f.panel.stop();
    }
});

it('applies a profile opt-out without waiting for the next minute', async () => {
    const f = await translationFixture();
    try {
        const notify = (key: string) => {
            f.panel.onSettingsChanged({ [key]: {} }, 'local');
        };
        notify('saviSpotifyTranslation:cached-entry');
        expect(f.reads).toHaveBeenCalledTimes(1);
        f.settings.translate = false;
        notify('_prof_learner_saviSpotifyTranslations');
        await f.attach('新しい行');
        expect(f.translations()).toHaveLength(1);
        expect(f.reads).toHaveBeenCalledTimes(2);
        expect(f.root.querySelector('.lines button span')).toBeNull();
        f.settings.translate = true;
        notify('activeSettingsProfile');
        await jest.advanceTimersByTimeAsync(500);
        expect(f.translations()).toHaveLength(2);
        f.panel.stop();
        notify('saviAccount');
        expect(f.reads).toHaveBeenCalledTimes(3);
    } finally {
        f.panel.stop();
    }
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
