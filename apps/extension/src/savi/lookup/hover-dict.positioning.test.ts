import { tok } from './hover-dict.testFixtures';
import type { SaviToken } from '../capture/daemon-client';
import { SaviHoverDictionary } from './hover-dict';

describe('hover highlight row changes', () => {
    let dict: SaviHoverDictionary;
    let line: HTMLElement;
    let highlight: HTMLDivElement;
    let flushed: { top: string; left: string; transition: string }[];
    const move = (element: HTMLElement, left: number, top: number, height = 24) =>
        (dict as any)._highlightBoxes(element, [{ left, top, width: 40, height }]);

    beforeEach(() => {
        dict = new SaviHoverDictionary();
        line = document.createElement('span');
        line.textContent = '字幕が二行に折り返す';
        document.body.append(line);
        highlight = (dict as any)._ensureHighlight(0);
        flushed = [];
        Object.defineProperty(highlight, 'offsetWidth', {
            get: () => {
                flushed.push({
                    top: highlight.style.top,
                    left: highlight.style.left,
                    transition: highlight.style.transition,
                });
                return 42;
            },
        });
    });

    afterEach(() => document.body.replaceChildren());

    it('glides between words on the same visible row, including small glyph-height differences', () => {
        move(line, 10, 100);
        flushed.length = 0;
        move(line, 60, 102, 22);
        expect(flushed).toEqual([]);
        expect(highlight.style.left).toBe('59px');
        expect(highlight.style.transition).toContain('left 60ms');
    });

    it('snaps between wrapped rows in the same subtitle element', () => {
        move(line, 200, 100);
        flushed.length = 0;
        move(line, 10, 132);
        expect(flushed).toEqual([{ top: '129px', left: '9px', transition: 'none' }]);
        expect(highlight.style.transition).toContain('left 60ms');
        flushed.length = 0;
        move(line, 60, 132);
        expect(flushed).toEqual([]);
    });

    it('snaps to a different subtitle element even at the same vertical position', () => {
        move(line, 200, 100);
        flushed.length = 0;
        move(document.createElement('span'), 10, 100);
        expect(flushed).toEqual([{ top: '97px', left: '9px', transition: 'none' }]);
    });

    it('snaps when a hidden highlight reappears on the same row', () => {
        move(line, 200, 100);
        (dict as any)._hideHighlight();
        flushed.length = 0;
        move(line, 10, 100);
        expect(flushed).toEqual([{ top: '97px', left: '9px', transition: 'none' }]);
    });
});

describe('hover overlays follow subtitle layout without mouse movement', () => {
    let dict: any;
    let line: HTMLElement;
    let rect: DOMRect;
    let frames: Map<number, FrameRequestCallback>;
    let frameId: number;
    const makeRect = (x: number, y: number, width: number, height: number) =>
        ({ x, y, left: x, top: y, right: x + width, bottom: y + height, width, height }) as DOMRect;
    const result = { entries: [], kanji: [{ kanji: '裏', keyword: 'back' }] };
    const frame = () => {
        const callbacks = [...frames.values()];
        frames.clear();
        callbacks.forEach((callback) => callback(0));
    };
    const CHAR = 20; // px per glyph in the fake layout below
    // Hover at (x, 410): the first 裏工作 is laid out at rect.left + 0..60, the second at 60..120.
    const show = (x = 210) =>
        dict._applyTokens(
            line,
            line.textContent,
            x,
            410,
            [
                { text: '裏工作', lemma: '裏工作' },
                { text: '裏工作', lemma: '裏工作' },
            ],
            dict._generation
        );
    const surface = (name: string) => document.querySelector(`.savi-dict-${name}`) as HTMLElement;

    beforeEach(() => {
        document.body.innerHTML = '<span>裏工作裏工作</span>';
        line = document.querySelector('span')!;
        rect = makeRect(200, 400, 120, 40);
        frames = new Map();
        frameId = 0;
        jest.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
            frames.set(++frameId, cb);
            return frameId;
        });
        jest.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => {
            frames.delete(id);
        });
        // jsdom has no layout; keep real DOM ranges and lay the line out as one
        // row of CHAR-px glyphs at `rect` (a zero rect = not laid out at all).
        Object.defineProperty(Range.prototype, 'getClientRects', {
            configurable: true,
            value(this: Range) {
                if (rect.width === 0 && rect.height === 0) return [];
                const start = this.startContainer === line ? 0 : this.startOffset;
                const end = this.endContainer === line ? line.textContent!.length : this.endOffset;
                return [makeRect(rect.left + start * CHAR, rect.top, (end - start) * CHAR, rect.height)];
            },
        });
        jest.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
            return makeRect(parseFloat(this.style.left) || 0, parseFloat(this.style.top) || 0, 300, 180);
        });
        dict = new SaviHoverDictionary();
        dict.start();
        jest.spyOn(dict, '_lookupDict').mockResolvedValue(result);
    });
    afterEach(() => {
        dict.stop();
        jest.restoreAllMocks();
        delete (Range.prototype as any).getClientRects;
        document.body.innerHTML = '';
    });

    it('opens details from the current cue when the lemma repeats', async () => {
        const open = jest.spyOn(dict, '_openWordDetail').mockImplementation(() => {});
        await show();
        line.textContent = '裏工作です。';
        await dict._applyTokens(
            line,
            line.textContent,
            210,
            410,
            [tok('裏工作', '裏工作'), tok('です。')],
            dict._generation
        );
        const details = Array.from(surface('popup').querySelectorAll('button')).find((button) =>
            button.textContent?.includes('Details')
        );
        details!.click();
        expect(open).toHaveBeenCalledWith('裏工作です。', expect.anything());
    });

    it.each(['same', 'replaced', 'removed'])(
        'retains the original tap across slow tokenization (%s line)',
        async (change) => {
            const open = jest.spyOn(dict, '_openWordDetail').mockResolvedValue(undefined);
            const neighbors = { prevLines: ['前'], nextLines: ['次'] };
            jest.spyOn(dict, '_neighborsOf').mockReturnValueOnce(neighbors);
            let resolve!: (tokens: SaviToken[]) => void;
            jest.spyOn(dict, '_tokenize').mockReturnValueOnce(
                new Promise((r) => {
                    resolve = r;
                })
            );
            const text = line.textContent!;
            const pending = dict._openWordDetailAt(line, text, 275, 410);
            if (change === 'replaced') line.textContent = '違う言葉です';
            if (change === 'removed') line.remove();
            resolve([tok('裏工作'), tok('裏工作')]);
            await pending;
            if (change === 'same') {
                expect(open).toHaveBeenCalledWith(
                    text,
                    expect.objectContaining({ start: 3 }),
                    null,
                    expect.objectContaining({ current: expect.any(Function), finish: expect.any(Function) }),
                    neighbors
                );
                const tap = open.mock.calls[0][3] as { current(): boolean };
                expect(tap.current()).toBe(true);
                dict.stop();
                expect(tap.current()).toBe(false);
            } else {
                expect(open).not.toHaveBeenCalled();
            }
        }
    );

    it('renders the latest prepared word once per animation frame', () => {
        line.className = 'asbplayer-subtitle-text';
        jest.spyOn(dict, '_tokenize').mockReturnValue([{ text: '裏工作裏工作', lemma: '裏工作' }]);
        dict._lookupDict.mockReturnValue(result);
        line.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 210, clientY: 410 }));
        expect(surface('popup')?.style.display).not.toBe('block');
        line.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 220, clientY: 410 }));
        line.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 230, clientY: 410 }));
        frame();
        expect(dict._lookupDict).toHaveBeenCalledTimes(1);
        expect(surface('popup')?.style.display).toBe('block');
        expect(surface('popup')?.textContent).toContain('裏工作');
    });

    it('does not restore a hover popup over an open study panel on the next frame', () => {
        line.className = 'asbplayer-subtitle-text';
        const tokenize = jest.spyOn(dict, '_tokenize').mockReturnValue([tok('裏工作'), tok('裏工作')]);
        dict._lookupDict.mockReturnValue(result);
        const move = () =>
            line.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 210, clientY: 410 }));
        move();
        dict._panelOpen = true;
        frame();
        move();
        frame();
        expect(tokenize).not.toHaveBeenCalled();
        expect(surface('popup')?.style.display).not.toBe('block');
        dict._onPanelClosed();
        move();
        frame();
        expect(surface('popup')?.style.display).toBe('block');
    });

    it('cancels pending mouse work when the dictionary stops', () => {
        line.className = 'asbplayer-subtitle-text';
        const tokenize = jest.spyOn(dict, '_tokenize');
        line.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 210, clientY: 410 }));
        dict.stop();
        frame();
        expect(tokenize).not.toHaveBeenCalled();
    });

    it('moves the outline, popup and bridge with controls hiding and showing', async () => {
        await show();
        const initial = ['highlight', 'popup', 'bridge'].map((name) => parseFloat(surface(name).style.top));
        rect = makeRect(200, 500, 120, 40);
        frame();
        ['highlight', 'popup', 'bridge'].forEach((name, i) =>
            expect(parseFloat(surface(name).style.top)).toBe(initial[i] + 100)
        );
        rect = makeRect(200, 400, 120, 40);
        frame();
        ['highlight', 'popup', 'bridge'].forEach((name, i) =>
            expect(parseFloat(surface(name).style.top)).toBe(initial[i])
        );
        expect(dict._lookupDict).toHaveBeenCalledTimes(1);
    });

    it('measures again when a delayed dictionary response arrives', async () => {
        let resolve!: (value: typeof result) => void;
        dict._lookupDict.mockReturnValue(
            new Promise((r) => {
                resolve = r;
            })
        );
        const pending = show();
        rect = makeRect(200, 500, 120, 40);
        frame();
        resolve(result);
        await pending;
        expect(parseFloat(surface('popup').style.top)).toBe(500 - 180 - 72 - 7);
    });

    it('reanchors the same dictionary term at a different position', async () => {
        const open = jest.spyOn(dict, '_openWordDetail').mockImplementation(() => {});
        await show(); // the first 裏工作
        rect = makeRect(350, 400, 120, 40);
        await show(350 + 70); // the second 裏工作, now laid out at 410..470
        frame();
        // Centered on that occurrence (its center, less half the popup width).
        expect(parseFloat(surface('popup').style.left)).toBe(350 + 60 + 30 - 150);
        expect(dict._lookupDict).toHaveBeenCalledTimes(1);
        const details = Array.from(surface('popup').querySelectorAll('button')).find((button) =>
            button.textContent?.includes('Details')
        );
        details!.click();
        expect(open).toHaveBeenCalledWith('裏工作裏工作', expect.objectContaining({ start: 3, end: 6 }));
    });

    it.each(['removed', 'replaced', 'hidden'])('clears overlays when the cue is %s', async (change) => {
        await show();
        if (change === 'removed') line.remove();
        if (change === 'replaced') line.textContent = '別の字幕です';
        if (change === 'hidden') rect = makeRect(0, 0, 0, 0);
        frame();
        ['highlight', 'popup', 'bridge'].forEach((name) => expect(surface(name).style.display).toBe('none'));
        expect(frames.size).toBe(0);
    });

    it('cancels tracking on stop', async () => {
        await show();
        expect(frames.size).toBe(1);
        dict.stop();
        expect(frames.size).toBe(0);
    });
});
