import { noteProblem } from './player-problems';
export type StudyAction = 'save_bookmark' | 'admit' | 'already_known';
export type StudyStatus =
    | 'saved'
    | 'learning'
    | 'known'
    | 'offline'
    | 'changed'
    | 'signed-out'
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
    changed: 'Account, language or video changed. Reopen the subtitle.',
    'signed-out': 'Sign in to Soak and reopen this subtitle.',
    unavailable: 'This selection is unavailable. Choose text from the subtitle.',
};

export function studyControls(study: VideoStudy, word?: { text: string; lemma: string; meaning: string }) {
    const section = document.createElement('section');
    section.setAttribute('aria-label', 'Study in Soak');
    const source = document.createElement('small');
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
    text.value = cue.lineText.replace(/<[^>]*>/g, '');
    text.rows = 2;
    Object.assign(text.style, {
        width: '100%',
        display: 'block',
        font: 'inherit',
        resize: 'vertical',
        boxSizing: 'border-box',
    });
    const picked = document.createElement('div');
    const status = document.createElement('div');
    status.setAttribute('role', 'status');
    let focus = word?.lemma || word?.text || '';
    let phrase = false;
    let meaning = word?.meaning || '';
    let pending = false;
    const ids = new Map<string, string>();
    const completed = new Set<string>();
    const buttons = new Map<StudyAction, HTMLButtonElement>();
    const key = (action: StudyAction) => JSON.stringify([focus, action]);
    function update() {
        picked.textContent = focus || 'Select a word or phrase above.';
        for (const [action, button] of buttons) {
            button.disabled = pending || !focus || completed.has(key(action));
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
        focus = selection === word?.text ? word.lemma : selection;
        meaning = selection === word?.text ? word.meaning : '';
        status.textContent = '';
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
        Object.assign(button.style, { font: 'inherit', padding: '6px', margin: '4px 4px 4px 0', cursor: 'pointer' });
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
                if (result === 'offline' || result === 'unavailable') noteProblem('save');
                if (result === 'signed-out') noteProblem('connection');
                status.textContent = states[result];
                if (['saved', 'learning', 'known'].includes(result)) completed.add(id);
                if (result === 'known' || result === 'already-known') {
                    completed.add(key('admit'));
                    completed.add(key('already_known'));
                }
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
