import type { SaviKanjiInfo } from '../capture/daemon-client';

export function createCompactKanjiRow(entry: SaviKanjiInfo, surface: 'popup' | 'panel') {
    const row = document.createElement('div');
    if (surface === 'panel') {
        Object.assign(row.style, { fontSize: '13.5px', lineHeight: '1.6' });
    }

    const character = document.createElement('span');
    Object.assign(character.style, {
        color: '#ffd166',
        fontSize: surface === 'panel' ? '16px' : '15px',
        marginRight: surface === 'panel' ? '8px' : '7px',
    });
    character.textContent = entry.kanji;
    const keyword = document.createElement('span');
    keyword.textContent = entry.keyword;
    row.append(character, keyword);

    if (entry.components?.length) {
        const components = document.createElement('span');
        Object.assign(components.style, { color: '#8a93a0', marginLeft: '6px' });
        components.textContent = '(' + entry.components.join(', ') + ')';
        row.appendChild(components);
    }
    return row;
}
