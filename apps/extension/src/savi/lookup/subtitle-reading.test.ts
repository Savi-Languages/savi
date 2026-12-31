import { baseTextOf } from './gloss-hover';
import { fragmentBoxes, rangeForCharSpan, tokenSpanAtPoint } from './hit-test';
import { SaviHoverDictionary } from './hover-dict';
import { tok } from './hover-dict.testFixtures';
import { decorateTargetTokens } from '../watch-review/target-decorator';
import { interestCue, SaviWatchInterest } from '../watch-review/watch-interest';
import { studyControls } from '../watch-review/video-study';

const plain = '猫が行く';
const rich = '<ruby>猫<rp>(</rp><rt><span>ねこ</span></rt><rp>)</rp></ruby>が<span>行く</span>';
const tokens = [tok('猫', '猫'), tok('が'), tok('行く', '行く')];
const repeated = (text: string) => [500, 4000].map((start) => ({ text, start, end: start + 1600, track: 0 }));
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
let line: HTMLElement;
const original = Object.getOwnPropertyDescriptor(Range.prototype, 'getClientRects');

beforeEach(() => {
    document.body.innerHTML =
        '<div class="asbplayer-subtitles"><span class="asbplayer-subtitle-text" data-track="0"></span></div>';
    line = document.querySelector('span')!;
    line.innerHTML = rich;
    // A ten-pixel grid for base glyphs. Give the pronunciation a separate row
    // so a range that straddles annotations will expose the extra hit area.
    Object.defineProperty(Range.prototype, 'getClientRects', {
        configurable: true,
        value(this: Range) {
            const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
            const rects = [];
            let x = 0;
            for (let n = walker.nextNode(); n; n = walker.nextNode()) {
                const annotation = n.parentElement?.closest('rt, rp');
                const count = n.textContent!.length;
                if (this.intersectsNode(n)) {
                    const from = n === this.startContainer ? this.startOffset : 0;
                    const to = n === this.endContainer ? this.endOffset : count;
                    rects.push({ left: x + 10 * from, top: annotation ? 0 : 30, width: 10 * (to - from), height: 10 });
                }
                if (!annotation) x += 10 * count;
            }
            return rects;
        },
    });
});
afterEach(() => {
    if (original) Object.defineProperty(Range.prototype, 'getClientRects', original);
    else delete (Range.prototype as any).getClientRects;
    jest.restoreAllMocks();
    delete (globalThis as any).browser;
    document.body.replaceChildren();
});

it('maps a decorated line back to base tokens and preserves both the visible labels and parentheses', () => {
    expect(baseTextOf(line)).toBe(plain);
    expect(rangeForCharSpan(line, 2, 4)?.toString()).toBe('行く');
    expect(rangeForCharSpan(line, 3, 5)).toBeNull();
    const marked = decorateTargetTokens(line, tokens, new Set(['行く']));
    expect(marked.map((node) => node.textContent)).toEqual(['行く']);
    expect(line.querySelector('ruby')?.textContent).toBe('猫(ねこ)');
    expect(tokenSpanAtPoint(line, tokens, 25, 35, { x: 0, y: 0 })?.token.text).toBe('行く');
});

it('excludes the readings between characters of a single token from its hit area', () => {
    line.innerHTML = '<ruby>銀<rt>ぎん</rt>行<rt>こう</rt></ruby>';
    expect(fragmentBoxes(line, 0, 2)).toEqual([{ left: 0, top: 30, width: 20, height: 10 }]);
    expect(tokenSpanAtPoint(line, [tok('銀行')], 12, 5, { x: 0, y: 0 })).toBeNull();
    expect(tokenSpanAtPoint(line, [tok('銀行')], 12, 35, { x: 0, y: 0 })?.token.text).toBe('銀行');
});

it.each([plain, rich])('matches the current primary line without capturing a gap or its translation (%s)', (source) => {
    const cues = repeated(source);
    expect(interestCue(cues, plain, 4500)).toBe(cues[1]);
    expect(interestCue(cues, plain, 3000)).toBeUndefined();
    expect(interestCue(cues, 'ねこ', 4500)).toBeUndefined();
    expect(
        interestCue(
            cues.map((c) => ({ ...c, track: 1 })),
            plain,
            4500
        )
    ).toBeUndefined();
});

it('refuses an ambiguous pronunciation while retaining each unique interval and explicit different line', () => {
    const rows = [
        { text: '<ruby>生<rt>なま</rt></ruby>', start: 1000, end: 3000 },
        { text: '<ruby>生<rt>せい</rt></ruby>', start: 1500, end: 3500 },
        { text: '猫', start: 1000, end: 3500 },
    ];
    expect(interestCue(rows, '生', 1499)).toBe(rows[0]);
    expect(interestCue(rows, '生', 3000)).toBe(rows[1]);
    expect(interestCue(rows, '猫', 2000)).toBe(rows[2]);
    expect(interestCue(rows, '生', 2000)).toBeUndefined();
    expect(interestCue(rows.slice().reverse(), '生', 2000)).toBeUndefined();
});

it('does not save the first subtitle from an overlapping pair through the toolbar', async () => {
    const rows = [...repeated(plain), { text: rich, start: 4200, end: 5100, track: 0 }];
    const video = document.createElement('video');
    video.currentTime = 4.5;
    const send = jest.fn(async (m: any) =>
        m.command === 'savi-watch-interest-config' ? { account: 'demo', mode: 'explore' } : { ok: true }
    );
    const watch = new SaviWatchInterest({
        video,
        subtitles: () => rows,
        send,
        metadata: () => ({ episodeId: 'e', title: 'Overlap' }),
    });
    try {
        watch.setToolbarEnabled(true);
        watch.start('ja');
        await settle();
        const root = document.querySelector('[data-savi-immersion]')!.shadowRoot!;
        const button = (name: string) =>
            Array.from(root.querySelectorAll('button')).find((b) => b.textContent === name)!;
        button('Savi modes').click();
        button('Study selection').click();
        button('Bookmark').click();
        await settle();
        expect(send.mock.calls.filter(([m]) => m.command === 'savi-save-watch-interest')).toHaveLength(0);
        expect(watch.studySelection(plain)).toBeUndefined();
        expect(watch.studySelection()).toBeUndefined();
        expect(button('Bookmark').disabled).toBe(true);
        expect(root.querySelector('[role=status]')?.textContent).toMatch(/overlap/i);
        expect(root.querySelector('textarea')).toBeNull();
        video.currentTime = 5.3;
        video.dispatchEvent(new Event('timeupdate'));
        expect(watch.studySelection()?.cue.lineStartMs).toBe(4000);
        expect(button('Bookmark').disabled).toBe(false);
        button('Bookmark').click();
        await settle();
        expect(send.mock.calls.filter(([m]) => m.command === 'savi-save-watch-interest')).toHaveLength(1);
    } finally {
        watch.stop();
    }
});

it.each(['tap', 'hover'])(
    'keeps the captured spelling for audio after a %s while retracting the base word',
    async (action) => {
        const video = document.createElement('video');
        const retract = jest.fn();
        const source = rich + ' &amp; 犬';
        const rows = repeated(source);
        rows[0].text = plain + ' & 犬';
        const notes = jest.fn(async (_request: any) => ({ ok: true, tokens: [], kanji: [], explanation: null }));
        (globalThis as any).browser = { runtime: { sendMessage: notes } };
        const dict = new SaviHoverDictionary(
            () => video,
            () => rows,
            undefined,
            undefined,
            retract
        ) as any;
        const panel = dict._ensureWordPanel();
        jest.spyOn(dict, '_episodeId').mockReturnValue('episode');
        jest.spyOn(dict, '_tokenize').mockReturnValue([...tokens, tok(' & 犬')]);
        jest.spyOn(dict, '_lookupDict').mockReturnValue({
            entries: [{ kanji: ['行く'], readings: ['いく'], senses: [{ pos: [], glosses: ['go'] }] }],
            kanji: [],
        });
        jest.spyOn(dict, '_captureScreenshot').mockResolvedValue(undefined);
        jest.spyOn(dict, '_maybeSendTranscript').mockResolvedValue(undefined);
        jest.spyOn(dict, '_toast').mockImplementation(() => {});
        line.innerHTML = source;
        try {
            dict.start();
            for (const [at, after] of [
                [1, 4.5],
                [4.5, 1],
            ]) {
                video.currentTime = at;
                if (action === 'tap') {
                    line.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 25, clientY: 35 }));
                    await settle();
                } else await dict._handleHover(line, 25, 35);
                const buttons =
                    action === 'tap'
                        ? document.querySelectorAll('.savi-word-panel button')
                        : dict._popupContent.querySelectorAll('button');
                const button = Array.from<HTMLButtonElement>(buttons).find((b) =>
                    b.textContent?.includes('Add to Anki')
                )!;
                video.currentTime = after;
                button.click();
                await settle();
                expect(retract).toHaveBeenLastCalledWith(plain + ' & 犬', '行く');
                if (action === 'tap') dict._onPanelClosed();
            }
            expect(
                notes.mock.calls
                    .map(([req]) => req.message)
                    .filter((m) => m.command === 'savi-mine-line')
                    .map((m) => m.lineText)
            ).toEqual([plain + ' & 犬', '猫(ねこ)が行く &amp; 犬']);
        } finally {
            panel.destroy();
            dict.stop();
        }
    }
);

it('keeps line breaks in the selected sentence without assigning their offsets to the next glyph', () => {
    line.innerHTML = '<ruby>猫<rt>ねこ</rt></ruby><br><span>行く</span>';
    const source = line.innerHTML;
    expect(baseTextOf(line)).toBe('猫\n行く');
    expect(rangeForCharSpan(line, 2, 4)?.toString()).toBe('行く');
    expect(fragmentBoxes(line, 1, 2)).toEqual([]);
    const marked = decorateTargetTokens(line, [tok('猫'), tok('\n'), tok('行く', '行く')], new Set(['行く']));
    expect(marked.map((el) => el.textContent)).toEqual(['行く']);
    const rows = [
        { text: '朝', start: 0, end: 900, track: 0 },
        { text: source, start: 1000, end: 2000, track: 0 },
    ];
    const dict = new SaviHoverDictionary(
        () => null,
        () => rows
    ) as any;
    expect(dict._neighborsOf(baseTextOf(line))).toEqual({ prevLines: ['朝'], nextLines: [] });
});

it('does not re-read the whole episode on every pointer move or query cues for untimed hover', async () => {
    const video = document.createElement('video');
    const rows = repeated(rich);
    const provider = jest.fn(() => rows);
    const dict = new SaviHoverDictionary(() => video, provider) as any;
    jest.spyOn(dict, '_tokenize').mockReturnValue(tokens);
    jest.spyOn(dict, '_lookupDict').mockReturnValue({
        entries: [{ kanji: ['行く'], readings: ['いく'], senses: [{ pos: [], glosses: ['go'] }] }],
        kanji: [],
    });
    const timings = jest.spyOn(rows, 'filter');
    try {
        for (const at of [1, 1.01, 1.02, 1.03, 1.04, 1.05]) {
            video.currentTime = at;
            await dict._handleHover(line, 25, 35);
        }
        expect(timings.mock.calls.length).toBeLessThanOrEqual(1);
        expect(dict._currentSpan).toBeDefined();
        const untimed = new SaviHoverDictionary(() => null, provider) as any;
        provider.mockClear();
        untimed._captureText(plain, NaN);
        expect(provider).not.toHaveBeenCalled();
    } finally {
        dict.stop();
    }
});

it('rejects stale Details and avoids mining the wrong audio while two readings overlap', async () => {
    const video = document.createElement('video');
    const rows = [...repeated(rich), { text: plain, start: 4200, end: 5000, track: 0 }];
    const dict = new SaviHoverDictionary(
        () => video,
        () => rows
    ) as any;
    const open = jest.spyOn(dict, '_openWordDetail').mockResolvedValue(undefined);
    const send = jest.fn(async (_request: any) => ({ ok: true }));
    (globalThis as any).browser = { runtime: { sendMessage: send } };
    jest.spyOn(dict, '_tokenize').mockReturnValue(tokens);
    jest.spyOn(dict, '_lookupDict').mockReturnValue({
        entries: [{ kanji: ['行く'], readings: ['いく'], senses: [{ pos: [], glosses: ['go'] }] }],
        kanji: [],
    });
    jest.spyOn(dict, '_episodeId').mockReturnValue('episode');
    jest.spyOn(dict, '_captureScreenshot').mockResolvedValue(undefined);
    jest.spyOn(dict, '_maybeSendTranscript').mockResolvedValue(undefined);
    const notice = jest.spyOn(dict, '_toast').mockImplementation(() => {});
    const click = (name: string) =>
        Array.from<HTMLButtonElement>(dict._popupContent.querySelectorAll('button'))
            .find((b) => b.textContent?.includes(name))!
            .click();
    try {
        video.currentTime = 1;
        await dict._handleHover(line, 25, 35);
        video.currentTime = 4.5;
        click('Details');
        expect(open).not.toHaveBeenCalled();
        expect(notice).toHaveBeenCalled();
        await dict._handleHover(line, 25, 35);
        click('Add to Anki');
        await settle();
        expect(send).not.toHaveBeenCalled();
        video.currentTime = 5.4;
        await dict._handleHover(line, 25, 35);
        click('Details');
        expect(open).toHaveBeenCalledTimes(1);
    } finally {
        dict.stop();
    }
});

it('lets a learner select a phrase across ruby without changing its saved source or timing', async () => {
    const video = document.createElement('video');
    video.currentTime = 4.5;
    const source = rich + '  &amp; 犬！';
    const rows = repeated(source);
    const send = jest.fn(async (message: any) =>
        message.command === 'savi-watch-interest-config' ? { account: 'one' } : 'saved'
    );
    const watcher = new SaviWatchInterest({
        video,
        subtitles: () => rows,
        metadata: () => ({ episodeId: 'demo', title: 'Story' }),
        send,
    });
    try {
        watcher.start('ja');
        await settle();
        const selection = watcher.studySelection()!;
        const controls = studyControls(selection);
        const text = controls.querySelector('textarea')!;
        expect(text.value).toBe('猫が行く  & 犬！');
        text.setSelectionRange(0, 4);
        text.dispatchEvent(new Event('select'));
        controls.querySelector('button')!.click();
        await settle();
        expect(send).toHaveBeenLastCalledWith(
            expect.objectContaining({
                account: 'one',
                focus: plain,
                phrase: true,
                action: 'save_bookmark',
                item: expect.objectContaining({ lineStartMs: 4000, lineEndMs: 5600, lineText: source }),
            })
        );
        rows[1].text = rows[1].text.replace('ねこ', 'ネコ');
        expect(await selection.apply('猫', '', false, 'admit', 'try')).toBe('changed');
        expect(send.mock.calls.filter(([m]) => m.command === 'savi-study-subtitle')).toHaveLength(1);
    } finally {
        watcher.stop();
    }
});

it.each([
    [plain, plain],
    [rich, plain],
    [rich, rich],
])('uses the same word, offset and occurrence on hover and tap for %s with source %s', async (html, source) => {
    line.innerHTML = html;
    const video = document.createElement('video');
    video.currentTime = 4.5;
    const rows = repeated(source);
    rows.splice(1, 0, {
        text: source === plain ? '朝' : '<ruby>朝<rt>あさ</rt></ruby>',
        start: 2150,
        end: 3100,
        track: 0,
    });
    const send = jest.fn(async (message: any) =>
        message.command === 'savi-watch-interest-config' ? { account: 'one' } : 'saved'
    );
    const watch = new SaviWatchInterest({
        video,
        subtitles: () => rows,
        metadata: () => ({ episodeId: 'demo', title: 'Story' }),
        send,
    });
    (globalThis as any).browser = {
        runtime: { sendMessage: jest.fn(async () => ({ tokens: [], explanation: null, kanji: [] })) },
    };
    const dict = new SaviHoverDictionary(
        () => video,
        () => rows,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        (text) => watch.studySelection(text)
    ) as any;
    const tokenize = jest.spyOn(dict, '_tokenize').mockReturnValue(tokens);
    const lookup = jest.spyOn(dict, '_lookupDict').mockReturnValue({
        entries: [{ kanji: ['行く'], readings: ['いく'], senses: [{ glosses: ['go'], pos: [] }] }],
        kanji: [],
    });
    const explain = jest.spyOn(dict, '_explainWord').mockResolvedValue({ explanation: null });
    const panel = dict._ensureWordPanel();
    try {
        watch.start('ja');
        await settle();
        dict.start();
        await dict._handleHover(line, 25, 35);
        expect(tokenize.mock.calls.map(([text]) => text)).toEqual([plain, plain]);
        expect(lookup).toHaveBeenCalledWith('行く');
        expect(dict._currentSpan).toMatchObject({ start: 2, end: 4, cue: plain });
        line.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 25, clientY: 35 }));
        await settle();
        const controls = document.querySelector('[aria-label="Study in Soak"]')!;
        expect(controls?.querySelector('textarea')?.value).toBe(plain);
        expect(explain).toHaveBeenCalledWith(plain, '行く', undefined, 2, {
            prevLines: [plain, '朝'],
            nextLines: [],
        });
        expect(send.mock.calls.filter(([m]) => m.command === 'savi-study-subtitle')).toHaveLength(0);
        controls.querySelector('button')!.click();
        await settle();
        expect(send).toHaveBeenLastCalledWith(
            expect.objectContaining({
                focus: '行く',
                phrase: false,
                item: expect.objectContaining({ lineStartMs: 4000, lineText: source }),
            })
        );
        expect(video.currentTime).toBe(4.5);
        expect(video.paused).toBe(true);
    } finally {
        panel.destroy();
        dict.stop();
        watch.stop();
    }
});
