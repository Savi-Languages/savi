// A tap-triggered word-study panel. Hover stays instant + purely rule-based;
// TAPPING a subtitle word opens this fuller view: the complete dictionary entry +
// kanji for the word, plus — fetched on demand — the AI in-context reading for
// THIS sentence and the whole-line breakdown. The slow, LLM-backed AI context
// lives HERE (behind a deliberate tap) so it can never delay or destabilize the
// hover popup. Inline-styled + appended to document.body, like the toast/popup.
import { hostOverlay } from '@/services/top-layer';
import { readingNote } from '@savi/shared/japanese-reading';
import { SaviDictEntry, SaviKanjiFull, SaviKanjiInfo, SaviToken } from '../capture/daemon-client';
import { headwordReading, surfaceLabel } from './headword';
import { SaviAiUnavailable } from '../messages';
import {
    sectionLabel,
    loadingRow,
    collapsible,
    unavailableMessage,
    breakdownUnavailableMessage,
    PANEL_CHROME,
    closeIcon,
} from './panel/sections';
import { renderCompactKanji, renderFullKanji } from './panel/kanji';

import { studyControls, type VideoStudy } from '../watch-review/video-study';
export interface WordPanelInput {
    study?: VideoStudy;
    term: string;
    token: SaviToken;
    entries: SaviDictEntry[];
    kanji: SaviKanjiInfo[];
    onMine: (button: HTMLButtonElement) => void;
}

/** The tapped word's contextual reading, resolved from the AI segmentation. */
export interface WordContext {
    gloss?: string;
    grammar?: string;
}

export class SaviWordPanel {
    private _el: HTMLDivElement | null = null;
    private _scroll: HTMLDivElement | null = null;
    private _ctxBody: HTMLDivElement | null = null; // "in this sentence" — the tapped word's AI gloss
    private _breakdownBody: HTMLDivElement | null = null; // whole-line AI breakdown
    private _explainBody: HTMLDivElement | null = null; // the rich "explain like a sensei" note
    private _kanjiBody: HTMLDivElement | null = null; // kanji section (compact → full RTK view)
    private _inTopLayer = false; // lifted over a bare fullscreen video (SV-44)

    /** @param _onClose called when the user dismisses the panel (×) so the owner
     *  can resume the video it paused. */
    constructor(private readonly _onClose?: () => void) {}

    /** Render the word's rule-based details immediately; the AI sections show a
     *  spinner until `setContext` fills them. */
    show(input: WordPanelInput) {
        const el = this._ensure();
        const scroll = this._scroll!;
        scroll.replaceChildren();
        this._ctxBody = null;
        this._breakdownBody = null;
        this._explainBody = null;
        this._kanjiBody = null;

        const head = document.createElement('div');
        Object.assign(head.style, { fontSize: '22px', fontWeight: '700', lineHeight: '1.25' });
        head.textContent = input.term;
        const headReading = headwordReading(input.term, input.token, input.entries);
        if (headReading) {
            const r = document.createElement('span');
            Object.assign(r.style, { fontSize: '15px', color: '#4cc2ff', marginLeft: '10px', fontWeight: '400' });
            r.textContent = headReading;
            head.appendChild(r);
        }
        scroll.appendChild(head);
        const spoken = surfaceLabel(input.term, input.token);
        if (spoken) {
            const form = document.createElement('div');
            form.textContent = spoken;
            scroll.appendChild(form);
        }

        // The lemma may have a different reading from the selected subtitle.
        const reading = input.term === input.token.text ? headReading : input.token.reading;
        const note = readingNote(input.token.text, reading);
        if (note) {
            const help = document.createElement('p');
            Object.assign(help.style, { margin: '8px 0', color: '#d6dbe2', font: 'inherit' });
            help.textContent = note;
            scroll.appendChild(help);
        }

        // Full dictionary entry (more generous than the hover popup).
        for (const entry of input.entries.slice(0, 3)) {
            const ol = document.createElement('ol');
            Object.assign(ol.style, {
                margin: '6px 0 4px',
                paddingLeft: '20px',
                fontSize: '14px',
                lineHeight: '1.5',
            });
            for (const sense of entry.senses.slice(0, 6)) {
                const li = document.createElement('li');
                li.textContent = sense.glosses.join('; ');
                ol.appendChild(li);
            }
            if (ol.childElementCount > 0) {
                scroll.appendChild(ol);
            }
        }

        // Kanji — compact (char + keyword + components) now; setKanji upgrades it to
        // the full RTK view (readings, examples, mnemonic stories) a beat later.
        if (input.kanji.length > 0) {
            scroll.appendChild(sectionLabel('漢字'));
            const kb = document.createElement('div');
            renderCompactKanji(kb, input.kanji);
            scroll.appendChild(kb);
            this._kanjiBody = kb;
        }

        // AI in-context (this word, this sentence) — spinner until setContext.
        scroll.appendChild(sectionLabel('✦ In this sentence', '#74c79a'));
        const ctx = document.createElement('div');
        Object.assign(ctx.style, { margin: '0 0 4px', lineHeight: '1.5' });
        ctx.appendChild(loadingRow('reading the sentence…'));
        scroll.appendChild(ctx);
        this._ctxBody = ctx;

        // The detailed, professor-style teaching note — spinner until setExplanation.
        const explain = document.createElement('div');
        Object.assign(explain.style, { margin: '4px 0 6px', lineHeight: '1.65', fontSize: '13.5px', color: '#d6dbe2' });
        explain.appendChild(loadingRow('asking the sensei…'));
        scroll.appendChild(explain);
        this._explainBody = explain;

        // Whole-line breakdown — collapsible (default collapsed to de-clutter);
        // spinner until setContext fills it.
        const breakdown = collapsible('Sentence breakdown', false);
        const bd = breakdown.body;
        bd.appendChild(loadingRow('segmenting the line…'));
        scroll.appendChild(breakdown.root);
        this._breakdownBody = bd;

        if (input.study)
            scroll.prepend(
                studyControls(input.study, {
                    text: input.token.text,
                    lemma: input.term,
                    meaning: input.entries[0]?.senses?.[0]?.glosses?.[0] ?? '',
                })
            );
        const mine = document.createElement('button');
        mine.textContent = '+ Add to Anki';
        Object.assign(mine.style, {
            display: 'block',
            width: '100%',
            marginTop: '12px',
            padding: '10px',
            borderRadius: '9px',
            border: 'none',
            background: '#ffd45e',
            color: '#1a1a1a',
            fontSize: '14px',
            fontWeight: '700',
            cursor: 'pointer',
        });
        const trigger = (e: Event) => {
            e.preventDefault();
            e.stopPropagation();
            input.onMine(mine);
        };
        mine.addEventListener('pointerdown', trigger);
        mine.addEventListener('click', trigger);
        scroll.appendChild(mine);

        el.style.display = 'flex';
        scroll.scrollTop = 0;
    }

    /** Fill the detailed teaching note (the professor-style in-context explanation).
     *  null ⇒ nothing to show; `why` says which of the several very different causes
     *  it was, so the note can be acted on. The dictionary above always stands. */
    setExplanation(text: string | null, why?: SaviAiUnavailable) {
        if (!this._explainBody) {
            return;
        }
        this._explainBody.replaceChildren();
        if (text && text.trim()) {
            Object.assign(this._explainBody.style, { color: '#d6dbe2', fontStyle: 'normal', fontSize: '13.5px' });
            for (const para of text.trim().split(/\n{2,}/)) {
                const p = document.createElement('p');
                Object.assign(p.style, { margin: '0 0 7px' });
                p.textContent = para.trim();
                this._explainBody.appendChild(p);
            }
            return;
        }
        Object.assign(this._explainBody.style, { color: '#93a0ad', fontStyle: 'italic', fontSize: '13px' });
        const { note, hint } = unavailableMessage(why);
        const line = document.createElement('div');
        line.textContent = note;
        this._explainBody.appendChild(line);
        if (hint) {
            const sub = document.createElement('div');
            Object.assign(sub.style, { marginTop: '3px', fontSize: '12px', color: '#7d8894' });
            sub.textContent = hint;
            this._explainBody.appendChild(sub);
        }
    }

    /** Upgrade the kanji section from the compact view to the full RTK/KANJIDIC view
     *  (readings, example compounds, mnemonic stories). Empty input keeps the compact. */
    setKanji(kanji: SaviKanjiFull[]) {
        if (this._kanjiBody && kanji.length > 0) {
            renderFullKanji(this._kanjiBody, kanji);
        }
    }

    /** Fill the AI sections once the daemon segmentation resolves. `featured` is the
     *  tapped word's contextual reading; `aiTokens` drives the whole-line breakdown.
     *  Both null ⇒ the AI call failed/was unavailable (graceful, rule-based stands),
     *  and `why` is the daemon's/background's reason for it — see
     *  `breakdownUnavailableMessage` for what each reason renders as. */
    setContext(featured: WordContext | null, aiTokens: SaviToken[] | null, why?: SaviAiUnavailable) {
        if (this._ctxBody) {
            this._ctxBody.replaceChildren();
            if (featured && (featured.gloss || featured.grammar)) {
                Object.assign(this._ctxBody.style, { color: '#9fd1a0', fontSize: '13.5px', fontStyle: 'normal' });
                this._ctxBody.textContent = `▸ ${[featured.gloss, featured.grammar].filter(Boolean).join(' · ')}`;
            } else if (aiTokens) {
                Object.assign(this._ctxBody.style, { color: '#93a0ad', fontSize: '13px', fontStyle: 'italic' });
                this._ctxBody.textContent = 'No distinct in-context reading — the dictionary entry above applies.';
            } else {
                // Segmentation failed, but the rich explanation below may still have
                // succeeded — don't contradict it with an "unavailable" note. Leave this
                // terse line empty; setExplanation() owns the all-failed messaging.
                this._ctxBody.textContent = '';
            }
        }
        if (this._breakdownBody) {
            this._breakdownBody.replaceChildren();
            if (!aiTokens) {
                // Same division of labour as the terse line above: when the
                // explanation ALSO failed, setExplanation() carries the loud,
                // actionable message (note + hint) — this stays a single honest
                // line naming the reason, never a second copy of the fix.
                const note = document.createElement('div');
                Object.assign(note.style, { color: '#93a0ad', fontStyle: 'italic', fontSize: '13px' });
                note.textContent = breakdownUnavailableMessage(why);
                this._breakdownBody.appendChild(note);
                return;
            }
            for (const t of aiTokens) {
                if (!t.text.trim()) {
                    continue; // whitespace gap token
                }
                const row = document.createElement('div');
                Object.assign(row.style, {
                    display: 'flex',
                    gap: '10px',
                    alignItems: 'baseline',
                    padding: '4px 0',
                    borderTop: '1px solid #222a35',
                });
                const surf = document.createElement('span');
                Object.assign(surf.style, { fontWeight: '650', minWidth: '82px', color: '#fff' });
                surf.textContent = t.reading && t.reading !== t.text ? `${t.text}（${t.reading}）` : t.text;
                const mean = document.createElement('span');
                Object.assign(mean.style, { flex: '1', color: '#d6dbe2' });
                const bits = [t.gloss, t.grammar].filter(Boolean) as string[];
                mean.textContent = bits.length > 0 ? bits.join(' · ') : t.lemma && t.lemma !== t.text ? t.lemma : '';
                row.appendChild(surf);
                row.appendChild(mean);
                this._breakdownBody.appendChild(row);
            }
        }
    }

    hide() {
        if (this._el) {
            this._el.style.display = 'none';
        }
    }

    /** Dismiss: hide + notify the owner (which resumes the paused video). */
    private _close() {
        this.hide();
        this._onClose?.();
    }

    /** Keep the panel paintable under the current fullscreen state (SV-44):
     *  inside the fullscreen element on streaming sites, in the top layer over
     *  a bare fullscreen video. Runs on every show, and the hover dictionary
     *  calls it on fullscreenchange — the panel stays up across the toggle,
     *  since it paused the video and must remain dismissable. */
    rehost() {
        if (this._el) {
            this._inTopLayer = hostOverlay(this._el, this._inTopLayer, PANEL_CHROME);
        }
    }

    destroy() {
        this._el?.remove();
        this._el = null;
        this._inTopLayer = false;
        this._scroll = null;
        this._ctxBody = null;
        this._breakdownBody = null;
        this._explainBody = null;
        this._kanjiBody = null;
    }

    private _ensure(): HTMLDivElement {
        if (this._el) {
            this.rehost();
            return this._el;
        }
        const el = document.createElement('div');
        el.className = 'savi-word-panel';
        Object.assign(el.style, {
            position: 'fixed',
            left: '50%',
            top: '56px',
            transform: 'translateX(-50%)',
            zIndex: '2147483647',
            width: 'min(94vw, 560px)',
            boxSizing: 'border-box',
            display: 'flex',
            flexDirection: 'column',
            padding: '14px 16px',
            borderRadius: '14px',
            background: 'rgba(20, 22, 28, 0.98)',
            color: '#fff',
            font: '400 14px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
            boxShadow: '0 10px 36px rgba(0, 0, 0, 0.6)',
            pointerEvents: 'auto',
            ...PANEL_CHROME,
        });
        el.style.display = 'none'; // hidden until show() flips it to flex

        const close = document.createElement('button');
        close.title = 'Close';
        Object.assign(close.style, {
            position: 'absolute',
            top: '10px',
            right: '12px',
            cursor: 'pointer',
            border: 'none',
            background: 'rgba(255,255,255,0.16)',
            color: '#fff',
            width: '26px',
            height: '26px',
            borderRadius: '50%',
            padding: '0',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            flex: '0 0 auto',
        });
        close.appendChild(closeIcon());
        close.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            this._close();
        });
        el.appendChild(close);

        const scroll = document.createElement('div');
        Object.assign(scroll.style, { overflowY: 'auto', paddingRight: '4px' });
        el.appendChild(scroll);

        this._el = el;
        this._scroll = scroll;
        this.rehost();
        return el;
    }
}
