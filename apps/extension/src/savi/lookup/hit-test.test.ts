import { SaviToken } from '../capture/daemon-client';
import {
    Box,
    boxesEqual,
    fragmentBoxes,
    highlightBoxes,
    popupAnchor,
    rowBoxes,
    textExtent,
    tokenSpanAtPoint,
} from './hit-test';
import { SaviHoverDictionary } from './hover-dict';

const tok = (text: string, lemma?: string): SaviToken => ({ text, lemma });
const box = (left: number, top: number, width: number, height: number): Box => ({ left, top, width, height });

// ── A fake layout ─────────────────────────────────────────────────────────
// jsdom lays nothing out, so `Range.getClientRects` is faked as a monospace
// grid: every character is CELL px wide, rows are ROW px apart, a glyph box is
// GLYPH px tall (leaving LEAD px of leading above and below), the text starts
// ORIGIN_Y down the viewport, and rows wrap every `cols` characters. That is
// enough to reproduce both things the caret got wrong: a point on either half
// of a glyph, and a word straddling a wrap.
const CELL = 10;
const ROW = 20;
const GLYPH = 12;
const LEAD = (ROW - GLYPH) / 2;
let cols = 100;
let originY = 0;

/** Position of (container, offset) in the document's text, walking text nodes
 *  in order. Element containers only ever come from `selectNodeContents`, so
 *  offset 0 means "before the first text inside" and anything else "after the
 *  last". */
function charIndex(container: Node, offset: number): number {
    const nodes: Text[] = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) nodes.push(n as Text);
    let node: Node = container;
    let off = offset;
    if (container.nodeType !== Node.TEXT_NODE) {
        const inside = nodes.filter((t) => container.contains(t));
        if (offset === 0) {
            node = inside[0];
            off = 0;
        } else {
            node = inside[inside.length - 1];
            off = node.textContent!.length;
        }
    }
    let acc = 0;
    for (const t of nodes) {
        if (t === node) return acc + off;
        acc += t.textContent!.length;
    }
    return acc;
}

const fakeRects = function (this: Range): DOMRect[] {
    const s = charIndex(this.startContainer, this.startOffset);
    const e = charIndex(this.endContainer, this.endOffset);
    const rects: DOMRect[] = [];
    for (let i = s; i < e; ) {
        const row = Math.floor(i / cols);
        const rowEnd = Math.min(e, (row + 1) * cols);
        const left = (i % cols) * CELL;
        const top = originY + row * ROW + LEAD;
        const width = (rowEnd - i) * CELL;
        rects.push({
            left,
            top,
            width,
            height: GLYPH,
            right: left + width,
            bottom: top + GLYPH,
            x: left,
            y: top,
        } as DOMRect);
        i = rowEnd;
    }
    return rects;
};

beforeAll(() => {
    (Range.prototype as any).getClientRects = fakeRects;
});
afterAll(() => {
    delete (Range.prototype as any).getClientRects;
});
beforeEach(() => {
    cols = 100;
    originY = 0;
});

const glyphMidY = (row: number) => originY + row * ROW + LEAD + GLYPH / 2;

/** A subtitle line laid out by the fake, returned as the [data-track] span. */
function line(text: string): HTMLElement {
    document.body.innerHTML = `<div class="asbplayer-subtitles"><span data-track="0" id="line">${text}</span></div>`;
    return document.getElementById('line') as HTMLElement;
}

// 同棲(0-1) 中(2) の(3) 男性(4-5) が(6) — concatenates to 同棲中の男性が
const tokens = [tok('同棲', '同棲'), tok('中'), tok('の'), tok('男性', '男性'), tok('が')];
const pad = { x: 2, y: 3 };

describe('tokenSpanAtPoint', () => {
    it('gives the RIGHT half of a word’s last glyph to that word, not the next (the caret bug)', () => {
        const el = line('同棲中の男性が');
        // 棲 is char 1: x 10..20. The caret at x=17 is the gap after it → offset 2 → 中.
        expect(tokenSpanAtPoint(el, tokens, 17, glyphMidY(0), pad)?.token.text).toBe('同棲');
        expect(tokenSpanAtPoint(el, tokens, 12, glyphMidY(0), pad)?.token.text).toBe('同棲');
        // The particle の (char 3, x 30..40) on its right half stays の.
        expect(tokenSpanAtPoint(el, tokens, 38, glyphMidY(0), pad)?.token.text).toBe('の');
        // Exactly on the boundary belongs to the glyph that starts there.
        expect(tokenSpanAtPoint(el, tokens, 40, glyphMidY(0), pad)?.token.text).toBe('男性');
    });

    it('carries the char span (for the AI segmentation lookup) and the lemma', () => {
        const el = line('同棲中の男性が');
        const hit = tokenSpanAtPoint(el, tokens, 45, glyphMidY(0), pad);
        expect(hit).toMatchObject({ start: 4, end: 6, token: { text: '男性', lemma: '男性' } });
    });

    it('returns punctuation and gap tokens as-is — the caller decides', () => {
        const el = line('同棲、中');
        const t = [tok('同棲', '同棲'), tok('、'), tok('中')];
        expect(tokenSpanAtPoint(el, t, 25, glyphMidY(0), pad)?.token.text).toBe('、');
    });

    it('misses beside the text', () => {
        const el = line('同棲中の男性が');
        expect(tokenSpanAtPoint(el, tokens, 200, glyphMidY(0), pad)).toBeNull();
        expect(tokenSpanAtPoint(el, tokens, 5, 200, pad)).toBeNull();
    });

    describe('a word that wraps', () => {
        beforeEach(() => {
            cols = 5; // 男性 = chars 4,5 → 男 ends row 0, 性 starts row 1
        });

        it('has one box per row, and `hit` is the row the point is on', () => {
            const el = line('同棲中の男性が');
            const onRow0 = tokenSpanAtPoint(el, tokens, 45, glyphMidY(0), pad);
            expect(onRow0?.token.text).toBe('男性');
            expect(onRow0?.boxes).toEqual([box(40, LEAD, 10, GLYPH), box(0, ROW + LEAD, 10, GLYPH)]);
            expect(onRow0?.hit).toEqual(box(40, LEAD, 10, GLYPH));

            const onRow1 = tokenSpanAtPoint(el, tokens, 5, glyphMidY(1), pad);
            expect(onRow1?.token.text).toBe('男性');
            expect(onRow1?.hit).toEqual(box(0, ROW + LEAD, 10, GLYPH));
        });

        it('never hands a row-1 point to a row-0 word beneath the same x', () => {
            const el = line('同棲中の男性が');
            // x=5 on row 1 is 性; on row 0 it is 同.
            expect(tokenSpanAtPoint(el, tokens, 5, glyphMidY(1), pad)?.token.text).toBe('男性');
            expect(tokenSpanAtPoint(el, tokens, 5, glyphMidY(0), pad)?.token.text).toBe('同棲');
        });
    });

    describe('the leading between rows', () => {
        beforeEach(() => {
            cols = 5;
        });
        // Row 0 glyphs span y 4..16, row 1 y 24..36; the gap is 16..24.

        it('is dead with no vertical slack', () => {
            const el = line('同棲中の男性が');
            expect(tokenSpanAtPoint(el, tokens, 5, 20, { x: 2, y: 0 })).toBeNull();
        });

        it('lands on the nearer row when the slack covers half the leading', () => {
            const el = line('同棲中の男性が');
            const slack = { x: 2, y: 3, lineHeight: ROW }; // (20 − 12) / 2 = 4px each side
            expect(tokenSpanAtPoint(el, tokens, 5, 19, slack)?.token.text).toBe('同棲'); // row 0
            expect(tokenSpanAtPoint(el, tokens, 5, 21, slack)?.token.text).toBe('男性'); // row 1
        });

        it('prefers an exact glyph hit over a padded neighbour', () => {
            const el = line('同棲中の男性が');
            // y=15 is inside row 0's glyph box; row 1's padded box (20..40) does not reach it,
            // but even with generous slack the exact hit wins.
            expect(tokenSpanAtPoint(el, tokens, 5, 15, { x: 2, y: 30 })?.token.text).toBe('同棲');
        });
    });
});

describe('fragmentBoxes', () => {
    it('walks nested spans (the target-word decorator splits text nodes)', () => {
        document.body.innerHTML =
            '<div class="asbplayer-subtitles"><span data-track="0" id="line">同<span class="savi-target">棲中</span>の</span></div>';
        const el = document.getElementById('line') as HTMLElement;
        expect(fragmentBoxes(el, 0, 2)).toEqual([box(0, LEAD, 20, GLYPH)]);
        expect(fragmentBoxes(el, 1, 4)).toEqual([box(10, LEAD, 30, GLYPH)]);
    });

    it('is empty past the text', () => {
        expect(fragmentBoxes(line('あい'), 0, 5)).toEqual([]);
    });
});

describe('rowBoxes', () => {
    it('unions rects on the same row — an element’s border box overlapping its own text', () => {
        expect(rowBoxes([box(10, 0, 20, 16), box(10, 0, 10, 16), box(20, 0, 10, 16)])).toEqual([box(10, 0, 20, 16)]);
    });

    it('keeps rows apart and orders them top to bottom', () => {
        expect(rowBoxes([box(0, 20, 10, 16), box(40, 0, 10, 16)])).toEqual([box(40, 0, 10, 16), box(0, 20, 10, 16)]);
    });

    it('drops the zero-sized rect a wrap can leave behind', () => {
        expect(rowBoxes([box(50, 0, 0, 16), box(0, 20, 10, 16)])).toEqual([box(0, 20, 10, 16)]);
    });
});

describe('boxesEqual', () => {
    it('tolerates sub-pixel jitter but not a real move or a different row count', () => {
        const a = [box(0, 0, 10, 12), box(0, 20, 10, 12)];
        expect(boxesEqual(a, [box(0.4, 0, 10, 12.3), box(0, 20.5, 10, 12)])).toBe(true);
        expect(boxesEqual(a, [box(1, 0, 10, 12), box(0, 20, 10, 12)])).toBe(false);
        expect(boxesEqual(a, [box(0, 0, 10, 12)])).toBe(false);
        expect(boxesEqual(a, null)).toBe(false);
    });
});

describe('highlightBoxes', () => {
    it('pads each row and drops the trailing letter-spacing from every one', () => {
        const rows = [box(40, 4, 10, 12), box(0, 24, 10, 12)];
        expect(highlightBoxes(rows, 2.5)).toEqual([box(39, 1, 9.5, 18), box(-1, 21, 9.5, 18)]);
    });

    it('never goes negative on a box narrower than the spacing', () => {
        expect(highlightBoxes([box(0, 0, 1, 12)], 5)[0].width).toBe(0);
    });
});

describe('textExtent / popupAnchor', () => {
    it('spans every row of the cue', () => {
        cols = 5;
        originY = 500;
        expect(textExtent(line('同棲中の男性が'))).toEqual({ top: 504, bottom: 536 });
    });

    it('aims at the fragment horizontally and the whole cue vertically', () => {
        const hit = box(0, 524, 10, 12);
        expect(popupAnchor(hit, { top: 504, bottom: 536 })).toEqual(box(0, 504, 10, 32));
        expect(popupAnchor(hit, null)).toEqual(hit);
    });
});

// ── Through the hover dictionary ──────────────────────────────────────────
// The background is faked at the browser.runtime seam (tokenize + dict), and
// the popup is jsdom-sized (0×0), which makes its top edge easy to predict:
// above the cue, it sits at cue-top − gap (48px floor) − arrow(7).
describe('SaviHoverDictionary hover — boxes and popup on a wrapped word', () => {
    const entries = [{ kanji: ['男性'], readings: ['だんせい'], senses: [{ pos: ['n'], glosses: ['man'] }] }];

    beforeEach(() => {
        cols = 5;
        originY = 500;
        (globalThis as any).browser = {
            runtime: {
                sendMessage: async (command: { message: { command: string; text?: string } }) => {
                    switch (command.message.command) {
                        case 'savi-tokenize':
                            return { tokens };
                        case 'savi-dict':
                            return { entries, kanji: [] };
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

    const hover = (dict: SaviHoverDictionary, el: HTMLElement, x: number, y: number) =>
        (dict as any)._handleHover(el, x, y) as Promise<void>;
    const shownBoxes = () =>
        Array.from(document.querySelectorAll<HTMLElement>('.savi-dict-highlight'))
            .filter((el) => el.style.display !== 'none')
            .map((el) => [el.style.left, el.style.top, el.style.width, el.style.height]);
    const popupTop = () => (document.querySelector('.savi-dict-popup') as HTMLElement).style.top;

    it('boxes both rows of the word and puts the popup above the whole cue', async () => {
        const el = line('同棲中の男性が');
        const dict = new SaviHoverDictionary();
        await hover(dict, el, 5, glyphMidY(1)); // 性, on the second row
        // One outline per row: 男 at the end of row 0, 性 at the start of row 1
        // (each padded 1px sideways, 3px vertically).
        expect(shownBoxes()).toEqual([
            ['39px', '501px', '12px', '18px'],
            ['-1px', '521px', '12px', '18px'],
        ]);
        // Above the CUE (top 504), not above the hovered fragment (top 524) —
        // which would have parked the popup on the first row. The gap is the
        // 48px floor (a 12px row × 1.8 is less), plus the arrow.
        expect(popupTop()).toBe(`${504 - 48 - 7}px`);
        expect(document.querySelector('.savi-dict-popup')?.textContent).toContain('男性');
        dict.stop();
    });

    it('re-aims the popup when the same word is hovered on its other row', async () => {
        const el = line('同棲中の男性が');
        const dict = new SaviHoverDictionary();
        await hover(dict, el, 5, glyphMidY(1)); // 性
        const bridge = document.querySelector('.savi-dict-bridge') as HTMLElement;
        const before = [bridge.style.left, bridge.style.width];
        await hover(dict, el, 45, glyphMidY(0)); // 男 — same term, different fragment
        expect(document.querySelector('.savi-dict-popup')?.textContent).toContain('男性');
        expect(shownBoxes()).toEqual([
            ['39px', '501px', '12px', '18px'],
            ['-1px', '521px', '12px', '18px'],
        ]);
        // The bridge follows the fragment under the cursor (its span starts at the popup's
        // left in jsdom, so only the width changes between x=0..10 and x=40..50).
        expect([bridge.style.left, bridge.style.width]).not.toEqual(before);
        dict.stop();
    });

    it('keeps the reading and Details action on the hovered occurrence', async () => {
        const el = line('明日も明日');
        const dict = new SaviHoverDictionary() as any;
        const open = jest.spyOn(dict, '_openWordDetail').mockResolvedValue(undefined);
        jest.spyOn(dict, '_tokenize').mockReturnValue([
            { ...tok('明日', '明日'), reading: 'あした' },
            tok('も'),
            { ...tok('明日', '明日'), reading: 'あす' },
        ]);
        try {
            await hover(dict, el, 5, glyphMidY(0));
            const popup = document.querySelector('.savi-dict-popup')!;
            expect(popup.textContent).toContain('あした');
            await hover(dict, el, 35, glyphMidY(0));
            expect(popup.textContent).toContain('あす');
            expect(popup.textContent).not.toContain('あした');
            const details = Array.from(popup.querySelectorAll('button')).find((b) =>
                b.textContent?.includes('Details')
            );
            details!.click();
            expect(open).toHaveBeenCalledWith('明日も明日', expect.objectContaining({ start: 3, end: 5 }));
        } finally {
            dict.stop();
        }
    });

    it('boxes the word whose last glyph is under the cursor’s right half', async () => {
        cols = 100;
        const el = line('同棲中の男性が');
        const dict = new SaviHoverDictionary();
        await hover(dict, el, 17, glyphMidY(0)); // right half of 棲
        expect(document.querySelector('.savi-dict-popup')?.textContent).toContain('同棲');
        expect(shownBoxes()).toEqual([['-1px', '501px', '22px', '18px']]);
        dict.stop();
    });

    it('lets the box linger through the grace on punctuation instead of clearing at once', async () => {
        cols = 100;
        const el = line('同棲、中');
        const t = [tok('同棲', '同棲'), tok('、'), tok('中')];
        (globalThis as any).browser.runtime.sendMessage = async (command: { message: { command: string } }) =>
            command.message.command === 'savi-tokenize' ? { tokens: t } : { entries, kanji: [] };
        const dict = new SaviHoverDictionary();
        await hover(dict, el, 5, glyphMidY(0)); // 同棲
        expect(shownBoxes().length).toBe(1);
        await hover(dict, el, 25, glyphMidY(0)); // 、
        expect(shownBoxes().length).toBe(1); // still up — a hide is merely scheduled
        expect((dict as any)._hideTimer).toBeDefined();
        await hover(dict, el, 35, glyphMidY(0)); // 中 — the pending hide is cancelled
        expect((dict as any)._hideTimer).toBeUndefined();
        expect(shownBoxes()).toEqual([['29px', '501px', '12px', '18px']]);
        dict.stop();
    });
});

// ── Fullscreen hosting (SV-44) ────────────────────────────────────────────
// Fullscreen paints only the fullscreened element's subtree; a body-level
// popup exists, gets positioned, and is never seen. The overlays must follow
// the player in — and come back out.
describe('SaviHoverDictionary — overlays follow the player into fullscreen', () => {
    const entries = [{ kanji: ['同棲'], readings: ['どうせい'], senses: [{ pos: ['n'], glosses: ['cohabitation'] }] }];
    let fullscreen: Element | null = null;

    beforeEach(() => {
        cols = 100;
        originY = 500;
        fullscreen = null;
        Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: () => fullscreen });
        (globalThis as any).browser = {
            runtime: {
                sendMessage: async (command: { message: { command: string } }) => {
                    switch (command.message.command) {
                        case 'savi-tokenize':
                            return { tokens };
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
        delete (document as any).fullscreenElement;
        delete (globalThis as any).browser;
    });

    /** The subtitle inside a player container — the element streaming sites fullscreen. */
    function playerWithLine(): { player: HTMLElement; el: HTMLElement } {
        document.body.innerHTML =
            '<div id="player"><div class="asbplayer-subtitles"><span data-track="0" id="line">同棲中の男性が</span></div></div>';
        return {
            player: document.getElementById('player') as HTMLElement,
            el: document.getElementById('line') as HTMLElement,
        };
    }
    const hover = (dict: SaviHoverDictionary, el: HTMLElement, x: number, y: number) =>
        (dict as any)._handleHover(el, x, y) as Promise<void>;
    const q = (sel: string) => document.querySelector(sel) as HTMLElement;
    const OVERLAYS = ['.savi-dict-popup', '.savi-dict-highlight', '.savi-dict-bridge'];
    const settle = () => new Promise((r) => setTimeout(r, 0));

    it('parents the popup, boxes and bridge inside the fullscreen container, and back on body on exit', async () => {
        const { player, el } = playerWithLine();
        fullscreen = player;
        const dict = new SaviHoverDictionary();
        dict.start();
        await hover(dict, el, 5, glyphMidY(0));
        for (const sel of OVERLAYS) {
            expect(q(sel).parentElement).toBe(player);
            expect(q(sel).hasAttribute('popover')).toBe(false); // inside the subtree: no top layer needed
        }
        fullscreen = null;
        document.dispatchEvent(new Event('fullscreenchange'));
        for (const sel of OVERLAYS) {
            expect(q(sel).parentElement).toBe(document.body);
            expect(q(sel).style.display).toBe('none'); // the layout it was anchored to is gone
        }
        dict.stop();
    });

    it('moves an overlay created windowed into the player when fullscreen starts', async () => {
        const { player, el } = playerWithLine();
        const dict = new SaviHoverDictionary();
        dict.start();
        await hover(dict, el, 5, glyphMidY(0));
        expect(q('.savi-dict-popup').parentElement).toBe(document.body);
        fullscreen = player;
        document.dispatchEvent(new Event('fullscreenchange'));
        expect(q('.savi-dict-popup').parentElement).toBe(player);
        // …and the next hover shows it there.
        await hover(dict, el, 5, glyphMidY(0));
        expect(q('.savi-dict-popup').style.display).toBe('block');
        expect(q('.savi-dict-popup').parentElement).toBe(player);
        dict.stop();
    });

    it('keeps the tap panel up across the toggle, re-hosted', async () => {
        const { player, el } = playerWithLine();
        fullscreen = player;
        const dict = new SaviHoverDictionary();
        dict.start();
        await (dict as any)._openWordDetail(el.textContent, { token: tokens[0], start: 0, end: 2 });
        await settle(); // let the panel's AI sections land while it exists
        const panel = q('.savi-word-panel');
        expect(panel.parentElement).toBe(player);
        expect(panel.style.display).toBe('flex');
        fullscreen = null;
        document.dispatchEvent(new Event('fullscreenchange'));
        expect(panel.parentElement).toBe(document.body);
        expect(panel.style.display).toBe('flex'); // still up — it paused the video
        dict.stop();
    });

    it('lifts the overlays into the top layer over a bare fullscreen video, keeping their borders', async () => {
        const shown: string[] = [];
        (HTMLElement.prototype as any).showPopover = function (this: HTMLElement) {
            shown.push(this.className);
        };
        (HTMLElement.prototype as any).hidePopover = function () {};
        try {
            document.body.innerHTML =
                '<video id="v"></video><div class="asbplayer-subtitles"><span data-track="0" id="line">同棲中の男性が</span></div>';
            fullscreen = document.getElementById('v');
            const el = document.getElementById('line') as HTMLElement;
            const dict = new SaviHoverDictionary();
            dict.start();
            await hover(dict, el, 5, glyphMidY(0));
            const popup = q('.savi-dict-popup');
            expect(popup.parentElement).toBe(document.body);
            expect(popup.getAttribute('popover')).toBe('manual');
            expect(shown).toEqual(
                expect.arrayContaining(['savi-dict-highlight', 'savi-dict-popup', 'savi-dict-bridge'])
            );
            // The popover reset drops an overlay's border; the popup's and the box's are kept.
            expect([popup.style.borderWidth, popup.style.borderStyle]).toEqual(['1px', 'solid']);
            expect([q('.savi-dict-highlight').style.borderWidth, q('.savi-dict-highlight').style.borderStyle]).toEqual([
                '1.5px',
                'solid',
            ]);
            dict.stop();
        } finally {
            delete (HTMLElement.prototype as any).showPopover;
            delete (HTMLElement.prototype as any).hidePopover;
        }
    });
});
