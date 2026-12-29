import { SaviAiUnavailable } from '../../messages';

const SVG_NS = 'http://www.w3.org/2000/svg';

// The panel's own chrome that lifting it into the top layer must not take
// away (the popover UA reset drops both — see hostOverlay).
export const PANEL_CHROME: Partial<CSSStyleDeclaration> = {
    maxHeight: '72vh',
    border: '1px solid #2a313c',
};

/** What to tell the user when an AI section is empty. Each case has a different
 *  fix, and only one of them is about a provider — the old copy claimed "provider
 *  busy" for all of them, which pointed debugging at rate limits when the real
 *  cause was usually that there was no credential to call with.
 *
 *  Each note names an ACTION, and the account cases stay distinct on purpose:
 *  `noAccount` means the extension is signed out (it owns its own sign-in —
 *  the fix is signing in here, not starting anything), `accountMismatch` means
 *  signed into the WRONG account (a real session; sign into the right one),
 *  and `accountUnverified` means the daemon can't verify accounts yet — where
 *  either sign-in instruction would send the user to fix the wrong thing. */
export function unavailableMessage(why?: SaviAiUnavailable): { note: string; hint?: string } {
    switch (why) {
        case 'noAccount':
            return {
                note: 'Sign in from savi settings to see AI explanations.',
                hint: 'The dictionary above works without an account.',
            };
        case 'accountMismatch':
            return {
                note: "This browser is signed into a different savi account than this computer's app.",
                hint: 'Sign into the same account in savi settings to get AI explanations.',
            };
        case 'accountUnverified':
            return {
                note: "The savi desktop app hasn't verified your account yet.",
                hint: 'Start the desktop app and sign in there once, then tap the word again.',
            };
        case 'disabled':
            return { note: 'AI explanations are turned off in savi settings.' };
        case 'noDaemon':
            return {
                note: "The savi desktop app isn't reachable.",
                hint: 'Start it to get AI explanations; the dictionary above works without it.',
            };
        case 'provider':
            return { note: "The AI provider didn't respond — the dictionary above still applies." };
        default:
            return { note: 'No AI explanation for this word right now.' };
    }
}

/** The one line the "Sentence breakdown" section shows when segmentation came
 *  back rule-based (`ai:false`). Deliberately ONE line and never a hint: the
 *  breakdown is collapsed by default and, when the account is the problem, the
 *  explanation section above already carries the loud, actionable message —
 *  a second copy of "sign in" here would just be noise. So the account /
 *  setting / daemon reasons reuse `unavailableMessage`'s note verbatim (one
 *  source of truth for that copy), and only the two reasons whose meaning
 *  differs for SEGMENTATION get their own wording:
 *  - `provider` on `/v2/segment` means a verified identity was relayed and the
 *    AI still produced no usable split — the cloud failed, the answer didn't
 *    parse, or its chunks didn't reconcile with the line's text (the daemon
 *    rejects a hallucinated boundary rather than render it). Either way the
 *    rule-based reading was kept, and the copy says so instead of blaming a
 *    "provider" the user can't see.
 *  - no reason at all (a pre-split background, or the request itself threw)
 *    stays neutral — the panel must not invent a cause. */
export function breakdownUnavailableMessage(why?: SaviAiUnavailable): string {
    switch (why) {
        case 'provider':
            return "The AI didn't return a split that matches this line — kept the rule-based reading instead.";
        case undefined:
            return 'No AI breakdown for this line right now.';
        default:
            return unavailableMessage(why).note;
    }
}

/** A tiny SMIL-animated spinner — no CSS/keyframes dependency, animates anywhere. */
function spinner(): SVGSVGElement {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('width', '13');
    svg.setAttribute('height', '13');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.style.flex = '0 0 auto';
    const track = document.createElementNS(SVG_NS, 'circle');
    track.setAttribute('cx', '12');
    track.setAttribute('cy', '12');
    track.setAttribute('r', '9');
    track.setAttribute('fill', 'none');
    track.setAttribute('stroke', 'currentColor');
    track.setAttribute('stroke-width', '3');
    track.setAttribute('stroke-opacity', '0.25');
    const arc = document.createElementNS(SVG_NS, 'path');
    arc.setAttribute('d', 'M12 3 a9 9 0 0 1 9 9');
    arc.setAttribute('fill', 'none');
    arc.setAttribute('stroke', 'currentColor');
    arc.setAttribute('stroke-width', '3');
    arc.setAttribute('stroke-linecap', 'round');
    const anim = document.createElementNS(SVG_NS, 'animateTransform');
    anim.setAttribute('attributeName', 'transform');
    anim.setAttribute('attributeType', 'XML');
    anim.setAttribute('type', 'rotate');
    anim.setAttribute('from', '0 12 12');
    anim.setAttribute('to', '360 12 12');
    anim.setAttribute('dur', '0.7s');
    anim.setAttribute('repeatCount', 'indefinite');
    arc.appendChild(anim);
    svg.appendChild(track);
    svg.appendChild(arc);
    return svg;
}

/** A small uppercase section heading. */
export function sectionLabel(text: string, color = '#8a93a0'): HTMLDivElement {
    const el = document.createElement('div');
    Object.assign(el.style, {
        fontSize: '10.5px',
        fontWeight: '700',
        letterSpacing: '0.05em',
        textTransform: 'uppercase',
        color,
        margin: '10px 0 4px',
    });
    el.textContent = text;
    return el;
}

/** A spinner + italic "loading" line. */
export function loadingRow(message: string): HTMLDivElement {
    const row = document.createElement('div');
    Object.assign(row.style, {
        display: 'flex',
        alignItems: 'center',
        gap: '7px',
        color: '#93a0ad',
        fontStyle: 'italic',
        fontSize: '13px',
    });
    row.appendChild(spinner());
    const t = document.createElement('span');
    t.textContent = message;
    row.appendChild(t);
    return row;
}

/** Compact kanji rows (char + keyword + components) — instant, from the dict lookup. */
/** A crisp, perfectly-centered × for the close button (flex-centered in a circle). */
export function closeIcon(): SVGSVGElement {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('width', '11');
    svg.setAttribute('height', '11');
    svg.setAttribute('viewBox', '0 0 12 12');
    svg.style.display = 'block';
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', 'M2 2 L10 10 M10 2 L2 10');
    path.setAttribute('stroke', 'currentColor');
    path.setAttribute('stroke-width', '1.6');
    path.setAttribute('stroke-linecap', 'round');
    svg.appendChild(path);
    return svg;
}

/** A click-to-toggle disclosure: an uppercase caret header + a show/hide body.
 *  Keeps long lists (kanji examples, the sentence breakdown) out of the way until
 *  the user wants them. Returns the body to fill. */
export function collapsible(label: string, defaultOpen: boolean): { root: HTMLDivElement; body: HTMLDivElement } {
    const root = document.createElement('div');
    const header = document.createElement('div');
    Object.assign(header.style, {
        display: 'flex',
        alignItems: 'center',
        gap: '6px',
        cursor: 'pointer',
        fontSize: '10.5px',
        fontWeight: '700',
        letterSpacing: '0.05em',
        textTransform: 'uppercase',
        color: '#8a93a0',
        margin: '10px 0 4px',
        userSelect: 'none',
    });
    const caret = document.createElement('span');
    Object.assign(caret.style, { fontSize: '9px', width: '8px', display: 'inline-block' });
    caret.textContent = defaultOpen ? '▾' : '▸';
    const text = document.createElement('span');
    text.textContent = label;
    header.appendChild(caret);
    header.appendChild(text);
    const body = document.createElement('div');
    body.style.display = defaultOpen ? 'block' : 'none';
    header.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const open = body.style.display === 'none';
        body.style.display = open ? 'block' : 'none';
        caret.textContent = open ? '▾' : '▸';
    });
    root.appendChild(header);
    root.appendChild(body);
    return { root, body };
}
