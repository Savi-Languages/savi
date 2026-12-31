import { noteProblem } from '../player-problems';
import { cueBaseText } from '../lookup/subtitle-text';
export type StudyAction = 'save_bookmark' | 'admit' | 'already_known';
export type StudyStatus =
    | 'saved'
    | 'learning'
    | 'known'
    | 'offline'
    | 'superseded'
    | 'conflict'
    | 'changed'
    | 'signed-out'
    | 'denied'
    | 'blocked'
    | 'already-known'
    | 'unavailable';
export type StudyCue = {
    lang: string;
    episodeId: string;
    episodeTitle: string;
    show: string;
    lineStartMs: number;
    lineEndMs: number;
    lineText: string;
};
export type StudyMessage = {
    command: 'savi-study-subtitle';
    account: string;
    item: StudyCue;
    focus: string;
    meaning: string;
    phrase: boolean;
    action: StudyAction;
    actionId: string;
};
export interface VideoStudy {
    cue: StudyCue;
    apply(focus: string, meaning: string, phrase: boolean, action: StudyAction, actionId: string): Promise<StudyStatus>;
}

const states: Record<StudyStatus, string> = {
    saved: 'Saved to Soak.',
    learning: 'In Soak review.',
    known: 'Marked known in Soak.',
    blocked: 'Review could not start. Check the daily limit and saved item in Soak.',
    'already-known': 'Already known. Return this word to learning in Soak to start review.',
    offline: 'Could not confirm. Reconnect and retry the same action.',
    superseded: 'This item changed in Soak. Choose the action again to confirm.',
    conflict: 'A different selection is already stored for this line. Check it in Soak.',
    changed: 'Account, language or video changed. Reopen the subtitle.',
    'signed-out': 'Sign in to Soak and reopen this subtitle.',
    denied: 'Study is unavailable for this source or account.',
    unavailable: 'This selection is unavailable. Choose text from the subtitle.',
};

export function studyControls(study: VideoStudy, word?: { text: string; lemma: string; meaning: string }) {
    const section = document.createElement('section');
    section.setAttribute('aria-label', 'Study in Soak');
    Object.assign(section.style, {
        overflowWrap: 'anywhere',
        borderBottom: '1px solid #38404b',
        marginBottom: '10px',
        paddingBottom: '8px',
    });
    const source = document.createElement('small');
    Object.assign(source.style, { display: 'block', paddingRight: '30px', color: '#c2ccd9' });
    const { cue } = study;
    const seconds = Math.floor(cue.lineStartMs / 1000);
    source.textContent = [
        cue.episodeTitle || cue.show,
        cue.lang,
        Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0'),
    ]
        .filter(Boolean)
        .join(' · ');
    const text = document.createElement('textarea');
    text.setAttribute('aria-label', 'Select a word or phrase');
    text.readOnly = true;
    text.value = cueBaseText(cue.lineText);
    text.rows = 2;
    Object.assign(text.style, {
        width: '100%',
        display: 'block',
        font: 'inherit',
        fontSize: '16px',
        color: '#fff',
        background: '#20252d',
        border: '1px solid #69727e',
        borderRadius: '6px',
        padding: '6px 8px',
        margin: '7px 0',
        resize: 'vertical',
        boxSizing: 'border-box',
    });
    const picked = document.createElement('div');
    Object.assign(picked.style, { color: '#b2dbff', fontWeight: '600' });
    const status = document.createElement('div');
    Object.assign(status.style, { color: '#d6dbe2', fontSize: '13px' });
    status.setAttribute('role', 'status');
    let focus = word?.lemma || word?.text || '';
    let phrase = false;
    let meaning = word?.meaning || '';
    let pending = false;
    const ids = new Map<string, string>();
    const completed = new Map<string, StudyStatus>();
    const buttons = new Map<StudyAction, HTMLButtonElement>();
    const key = (action: StudyAction) => JSON.stringify([focus, meaning, phrase, action]);
    const confirmations = () => {
        const saved = completed.get(key('save_bookmark'));
        const progress = completed.get(key('already_known')) ?? completed.get(key('admit'));
        return [saved, progress]
            .map((value) => (value ? states[value] : ''))
            .filter(Boolean)
            .join(' ');
    };
    function update() {
        text.disabled = pending;
        picked.textContent = focus || 'Select a word or phrase above.';
        for (const [action, button] of buttons) {
            button.disabled = pending || !focus || completed.has(key(action));
            button.style.cursor = button.disabled ? 'default' : 'pointer';
            button.style.background = button.disabled ? '#20252d' : '#31475e';
            button.style.color = button.disabled ? '#b6c1cf' : '#fff';
        }
    }
    text.onselect = () => {
        if (pending || text.selectionStart === text.selectionEnd) return;
        const selection = text.value.slice(text.selectionStart, text.selectionEnd).trim();
        if (!selection) return;
        const parts =
            typeof Intl.Segmenter === 'function'
                ? Array.from(new Intl.Segmenter(cue.lang, { granularity: 'word' }).segment(selection)).filter(
                      (p) => p.isWordLike
                  ).length
                : selection.split(/\s+/u).length;
        phrase = selection !== word?.text && parts > 1;
        focus = selection === word?.text ? word.lemma || selection : selection;
        meaning = selection === word?.text ? word.meaning : '';
        status.textContent = confirmations();
        update();
    };
    section.append(source, text, picked);
    for (const [action, label] of [
        ['save_bookmark', 'Save'],
        ['admit', 'Start review'],
        ['already_known', 'Mark known'],
    ] as const) {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = label;
        Object.assign(button.style, {
            font: 'inherit',
            fontWeight: '600',
            border: '1px solid #69727e',
            borderRadius: '6px',
            padding: '8px 10px',
            margin: '6px 6px 6px 0',
            minHeight: '40px',
        });
        button.onclick = async (event) => {
            event.stopPropagation();
            event.preventDefault();
            const id = key(action);
            if (pending || !focus || completed.has(id)) return;
            pending = true;
            update();
            status.textContent = 'Saving…';
            try {
                const attempt = ids.get(id) ?? crypto.randomUUID();
                ids.set(id, attempt);
                const result = await study.apply(focus, meaning, phrase, action, attempt);
                // A replay can confirm a newer decision. Only a fresh click may replace it.
                if (result === 'superseded') {
                    ids.delete(id);
                    if (action !== 'save_bookmark') {
                        completed.delete(key('admit'));
                        completed.delete(key('already_known'));
                        ids.delete(key('admit'));
                        ids.delete(key('already_known'));
                    }
                }
                if (result === 'offline' || result === 'unavailable') noteProblem('save');
                if (result === 'signed-out') noteProblem('connection');
                status.textContent = states[result];
                if (result === 'saved' || result === 'learning') completed.set(id, result);
                if (result === 'known' || result === 'already-known') {
                    completed.set(key('admit'), result);
                    completed.set(key('already_known'), result);
                }
                if (completed.has(id)) status.textContent = confirmations();
            } catch {
                noteProblem('save');
                status.textContent = states.offline;
            } finally {
                pending = false;
                update();
            }
        };
        buttons.set(action, button);
        section.append(button);
    }
    section.append(status);
    section.addEventListener('keydown', (event) => event.stopPropagation());
    section.addEventListener('pointerdown', (event) => event.stopPropagation());
    update();
    return section;
}
