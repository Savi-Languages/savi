import { SaviDictEntry, SaviKanjiInfo, SaviToken } from '../../capture/daemon-client';
import { headwordReading, surfaceLabel } from '../headword';
import { createCompactKanjiRow } from '../compact-kanji';
import { Box, boxBottom, HitPad } from '../hit-test';

const POPUP_BG = '#171b22';
export const ARROW_SIZE = 7; // px; the triangle that points from the popup to the word
const POPUP_MIN_GAP = 48; // leave the neighboring text row accessible

export const POPUP_STYLE: Partial<CSSStyleDeclaration> = {
    position: 'fixed',
    zIndex: '2147483647',
    maxWidth: '360px',
    background: POPUP_BG,
    color: '#e8eaed',
    border: '1px solid #2a313c',
    borderRadius: '14px',
    padding: '15px 18px',
    boxShadow: '0 8px 30px rgba(0,0,0,0.5)',
    font: '14px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Hiragino Sans", "Noto Sans JP", sans-serif',
    pointerEvents: 'auto',
    display: 'none',
};

// A soft gray box that glides between words as the cursor moves, like Language
// Reactor. Non-interactive so it never eats the caret hit-test under it.
export const HIGHLIGHT_STYLE: Partial<CSSStyleDeclaration> = {
    position: 'fixed',
    zIndex: '2147483646', // just beneath the popup
    pointerEvents: 'none',
    boxSizing: 'border-box',
    padding: '0', // inline, so the popover UA padding never applies in the top layer
    border: '1.5px solid rgba(76, 194, 255, 0.8)',
    borderRadius: '5px',
    background: 'rgba(76, 194, 255, 0.14)',
    transition: 'left 60ms linear, top 60ms linear, width 60ms linear, height 60ms linear',
    display: 'none',
};

// What lifting an overlay into the top layer must not take away: the popover
// UA reset drops an overlay's own border (see hostOverlay).
export const POPUP_KEEP: Partial<CSSStyleDeclaration> = { border: POPUP_STYLE.border };
export const HIGHLIGHT_KEEP: Partial<CSSStyleDeclaration> = { border: HIGHLIGHT_STYLE.border };
export const TOAST_KEEP: Partial<CSSStyleDeclaration> = { border: '1px solid' };

// The "+ Add to Anki" button at the bottom of the popup. The popup itself is
// interactive (pointer-events:auto) and stays alive while hovered, so the
// button is clickable without the popup vanishing.
const MINE_BTN_STYLE: Partial<CSSStyleDeclaration> = {
    display: 'block',
    width: '100%',
    marginTop: '10px',
    padding: '6px 12px',
    fontSize: '13px',
    fontWeight: '600',
    color: '#171b22',
    background: '#4cc2ff',
    border: 'none',
    borderRadius: '10px',
    cursor: 'pointer',
};

// Secondary button — opens the whole-line AI breakdown panel.
const BREAKDOWN_BTN_STYLE: Partial<CSSStyleDeclaration> = {
    display: 'block',
    width: '100%',
    marginTop: '6px',
    padding: '5px 12px',
    fontSize: '12.5px',
    fontWeight: '600',
    color: '#cfd6df',
    background: 'transparent',
    border: '1px solid #3a424e',
    borderRadius: '10px',
    cursor: 'pointer',
};

export function renderEntry(
    term: string,
    token: SaviToken,
    entries: SaviDictEntry[],
    kanji: SaviKanjiInfo[],
    onMine: (button: HTMLButtonElement) => void,
    onDetails: () => void
): HTMLElement {
    const root = document.createElement('div');

    const head = document.createElement('div');
    Object.assign(head.style, { fontSize: '20px', fontWeight: '650', lineHeight: '1.3', marginBottom: '6px' });
    head.textContent = term;
    const headReading = headwordReading(term, token, entries);
    if (headReading) {
        const reading = document.createElement('span');
        Object.assign(reading.style, {
            fontSize: '13px',
            color: '#4cc2ff',
            marginLeft: '8px',
            fontWeight: '400',
        });
        reading.textContent = headReading;
        head.appendChild(reading);
    }
    root.appendChild(head);
    const spoken = surfaceLabel(term, token);
    if (spoken) {
        const form = document.createElement('div');
        form.textContent = spoken;
        root.appendChild(form);
    }

    for (const entry of entries.slice(0, 2)) {
        const ol = document.createElement('ol');
        Object.assign(ol.style, {
            margin: '4px 0 8px',
            paddingLeft: '18px',
            fontSize: '14px',
            lineHeight: '1.45',
        });
        for (const sense of entry.senses.slice(0, 4)) {
            const li = document.createElement('li');
            li.textContent = sense.glosses.join('; ');
            ol.appendChild(li);
        }
        if (ol.childElementCount > 0) {
            root.appendChild(ol);
        }
    }

    // Kanji breakdown — compact (char + Heisig keyword + components). The full
    // mnemonic story is reserved for the mined card so the popup stays small.
    if (kanji.length > 0) {
        const box = document.createElement('div');
        Object.assign(box.style, {
            marginTop: '6px',
            paddingTop: '6px',
            borderTop: '1px solid #2a313c',
            fontSize: '13px',
            lineHeight: '1.55',
        });
        for (const entry of kanji) {
            box.appendChild(createCompactKanjiRow(entry, 'popup'));
        }
        root.appendChild(box);
    }

    const mine = document.createElement('button');
    mine.className = 'savi-mine-btn';
    mine.textContent = '+ Add to Anki';
    Object.assign(mine.style, MINE_BTN_STYLE);
    const trigger = (e: Event) => {
        e.stopPropagation();
        e.preventDefault();
        onMine(mine);
    };
    // pointerdown fires on press, so it survives the cursor dragging off the
    // button before release (which cancels a `click`). `click` stays as a
    // fallback (keyboard/non-pointer); the in-flight guard prevents a double.
    mine.addEventListener('pointerdown', trigger);
    mine.addEventListener('click', trigger);
    root.appendChild(mine);

    // "Details & context" — opens the tap panel: the full dictionary entry plus
    // the on-demand AI in-context reading. (Tapping the word itself does the same.)
    const details = document.createElement('button');
    details.textContent = '✦ Details & context';
    Object.assign(details.style, BREAKDOWN_BTN_STYLE);
    const detailsTrigger = (e: Event) => {
        e.stopPropagation();
        e.preventDefault();
        onDetails();
    };
    details.addEventListener('pointerdown', detailsTrigger);
    details.addEventListener('click', detailsTrigger);
    root.appendChild(details);

    return root;
}

// Anchor the popup to the hovered word's row fragment horizontally and to the
// whole cue vertically: centered above the cue with a clear gap, arrow pointing
// at the fragment's center. Above the CUE rather than the fragment, because a
// word on a wrapped cue's second row would otherwise get the popup sitting on
// top of the first row. The gap scales with the ROW height (`rowHeight`, the
// hovered fragment's) so a neighboring text row stays accessible; a popup
// taller than the space scrolls internally instead of covering that row or
// leaving the viewport; and it flips below when there is more room there.
export function positionPopup(
    popup: HTMLDivElement,
    arrow: HTMLDivElement,
    anchor: Box,
    rowHeight: number = anchor.height
) {
    const content = popup.querySelector<HTMLElement>('[data-savi-popup-content]');
    if (content) content.style.maxHeight = '';
    let pr = popup.getBoundingClientRect();
    const margin = 8;
    const wordCenterX = anchor.left + anchor.width / 2;

    let left = wordCenterX - pr.width / 2;
    left = Math.max(margin, Math.min(left, window.innerWidth - pr.width - margin));

    const anchorBottom = boxBottom(anchor);
    const gap = Math.max(POPUP_MIN_GAP, Math.ceil(rowHeight * 1.8));
    const aboveSpace = Math.max(0, anchor.top - gap - ARROW_SIZE - margin);
    const belowSpace = Math.max(0, window.innerHeight - anchorBottom - gap - ARROW_SIZE - margin);
    const below = pr.height > aboveSpace && belowSpace > aboveSpace;
    const available = below ? belowSpace : aboveSpace;
    if (content && pr.height > available) {
        const chrome = pr.height - content.getBoundingClientRect().height;
        content.style.maxHeight = `${Math.max(0, available - chrome)}px`;
        content.style.overflowY = 'auto';
        pr = popup.getBoundingClientRect();
    }
    const top = below ? anchorBottom + gap + ARROW_SIZE : anchor.top - pr.height - gap - ARROW_SIZE;

    popup.style.left = `${left}px`;
    popup.style.top = `${top}px`;

    // Arrow tracks the word's center even when the popup is clamped to an edge.
    const arrowLeft = Math.max(ARROW_SIZE + 6, Math.min(wordCenterX - left, pr.width - ARROW_SIZE - 6));
    arrow.style.left = `${arrowLeft}px`;
    arrow.style.transform = 'translateX(-50%)';
    if (below) {
        arrow.style.top = `-${ARROW_SIZE}px`;
        arrow.style.bottom = '';
        arrow.style.borderTop = '';
        arrow.style.borderBottom = `${ARROW_SIZE}px solid ${POPUP_BG}`;
    } else {
        arrow.style.bottom = `-${ARROW_SIZE}px`;
        arrow.style.top = '';
        arrow.style.borderBottom = '';
        arrow.style.borderTop = `${ARROW_SIZE}px solid ${POPUP_BG}`;
    }
}

/** Hit-test slack for a subtitle line: 2px sideways, and vertically half the
 *  row's leading (from the line's computed line-height), so the gap between two
 *  wrapped rows still lands on the nearer row — as the old caret snap did. */
export function hitPadFor(line: HTMLElement): HitPad {
    const lineHeight = parseFloat(getComputedStyle(line).lineHeight);
    return { x: 2, y: 3, lineHeight: Number.isFinite(lineHeight) ? lineHeight : undefined };
}
