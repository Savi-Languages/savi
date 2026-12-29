import { SaviKanjiFull, SaviKanjiInfo } from '../../capture/daemon-client';
import { createCompactKanjiRow } from '../compact-kanji';
import { collapsible } from './sections';

export function renderCompactKanji(container: HTMLElement, list: SaviKanjiInfo[]) {
    container.replaceChildren(...list.map((entry) => createCompactKanjiRow(entry, 'panel')));
}

/** The full RTK/KANJIDIC view per kanji: big char + keyword, ON readings, example
 *  compounds with meanings, components, and the user's + community mnemonic stories. */
export function renderFullKanji(container: HTMLElement, list: SaviKanjiFull[]) {
    container.replaceChildren();
    list.forEach((k, i) => {
        const card = document.createElement('div');
        Object.assign(card.style, { padding: '8px 0', borderTop: i === 0 ? 'none' : '1px solid #222a35' });

        const head = document.createElement('div');
        Object.assign(head.style, { display: 'flex', alignItems: 'baseline', gap: '10px', flexWrap: 'wrap' });
        const ch = document.createElement('span');
        Object.assign(ch.style, { color: '#ffd166', fontSize: '26px', lineHeight: '1' });
        ch.textContent = k.kanji;
        head.appendChild(ch);
        const kw = document.createElement('span');
        Object.assign(kw.style, { fontWeight: '650', fontSize: '15px' });
        kw.textContent = k.keyword;
        head.appendChild(kw);
        if (k.on && k.on.length > 0) {
            const on = document.createElement('span');
            Object.assign(on.style, { color: '#4cc2ff', fontSize: '12.5px' });
            on.textContent = k.on.join('・');
            head.appendChild(on);
        }
        card.appendChild(head);

        if (k.components && k.components.length > 0) {
            const comp = document.createElement('div');
            Object.assign(comp.style, { color: '#8a93a0', fontSize: '12px', margin: '3px 0' });
            comp.textContent = k.components.join(' · ');
            card.appendChild(comp);
        }

        if (k.examples && k.examples.length > 0) {
            const { root, body } = collapsible(`${k.examples.length} example words`, false);
            Object.assign(body.style, { fontSize: '12.5px', lineHeight: '1.6', margin: '2px 0 4px' });
            for (const e of k.examples.slice(0, 6)) {
                const row = document.createElement('div');
                const w = document.createElement('span');
                Object.assign(w.style, { color: '#fff', fontWeight: '600' });
                w.textContent = e.reading ? `${e.word}（${e.reading}）` : e.word;
                row.appendChild(w);
                if (e.gloss) {
                    const g = document.createElement('span');
                    Object.assign(g.style, { color: '#aab2bd', marginLeft: '7px' });
                    g.textContent = e.gloss;
                    row.appendChild(g);
                }
                body.appendChild(row);
            }
            card.appendChild(root);
        }

        const stories: Array<[string, string | null | undefined]> = [
            ['Your story', k.story],
            ['Community story', k.communityStory],
        ];
        for (const [label, story] of stories) {
            if (story && story.trim()) {
                const s = document.createElement('div');
                Object.assign(s.style, { margin: '4px 0 0', fontSize: '12.5px', lineHeight: '1.55', color: '#d6dbe2' });
                const lbl = document.createElement('span');
                Object.assign(lbl.style, {
                    color: '#8a93a0',
                    fontSize: '10px',
                    fontWeight: '700',
                    textTransform: 'uppercase',
                    letterSpacing: '0.04em',
                    marginRight: '6px',
                });
                lbl.textContent = label;
                s.appendChild(lbl);
                s.appendChild(document.createTextNode(story.trim()));
                card.appendChild(s);
            }
        }

        container.appendChild(card);
    });
}
